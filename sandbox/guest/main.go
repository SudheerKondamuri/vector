// The first process of a sandbox virtual machine. It prepares the committed image as the root of every command and runs the
// commands it receives over one virtio port. The protocol is described in lib/sandbox/protocol.ts.
//
// Nothing here is trusted by the host: submitted code that takes over this machine can only lie about the result of its own
// check, which it could do before by controlling its own output.
package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	root       = "/image"
	job        = "/sys/fs/cgroup/job"
	submission = 65534
	frameLimit = 64 * 1024
)

type limits struct {
	MemoryMiB int  `json:"memoryMiB"`
	Pids      int  `json:"pids"`
	OpenFiles int  `json:"openFiles"`
	WorkMiB   int  `json:"workMiB"`
	TmpMiB    int  `json:"tmpMiB"`
	Execute   bool `json:"execute"`
}
type opening struct {
	Limits limits   `json:"limits"`
	Env    []string `json:"env"`
	Now    int64    `json:"now"`
}
type command struct {
	Args  []string `json:"args"`
	Cwd   string   `json:"cwd"`
	As    string   `json:"as"`
	Input bool     `json:"input"`
	Limit int      `json:"limit"`
}
type ending struct {
	Code        int  `json:"code"`
	Truncated   bool `json:"truncated"`
	OutOfMemory bool `json:"outOfMemory"`
}

type port struct {
	in  *bufio.Reader
	out *os.File
	mu  sync.Mutex
}

func (p *port) read() (byte, []byte, error) {
	var head [5]byte
	if _, err := io.ReadFull(p.in, head[:]); err != nil {
		return 0, nil, err
	}
	size := binary.BigEndian.Uint32(head[1:])
	if size > 4*1024*1024 {
		return 0, nil, errors.New("frame too large")
	}
	body := make([]byte, size)
	_, err := io.ReadFull(p.in, body)
	return head[0], body, err
}

func (p *port) write(kind byte, body []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	frame := make([]byte, 5+len(body))
	frame[0] = kind
	binary.BigEndian.PutUint32(frame[1:], uint32(len(body)))
	copy(frame[5:], body)
	_, err := p.out.Write(frame)
	return err
}

func (p *port) json(kind byte, value any) error {
	body, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return p.write(kind, body)
}

// Sends what a command prints, up to the limit. The rest is read and dropped, so a flood never blocks the command.
type output struct {
	port      *port
	kind      byte
	left      int
	truncated bool
}

func (o *output) Write(chunk []byte) (int, error) {
	size := len(chunk)
	if len(chunk) > o.left {
		o.truncated = true
		chunk = chunk[:o.left]
	}
	o.left -= len(chunk)
	for len(chunk) > 0 {
		part := chunk[:min(len(chunk), frameLimit)]
		if err := o.port.write(o.kind, part); err != nil {
			return 0, err
		}
		chunk = chunk[len(part):]
	}
	return size, nil
}

func must(what string, err error) {
	if err != nil {
		panic(fmt.Sprintf("%s: %v", what, err))
	}
}

func mount(source, target, kind string, flags uintptr, data string) {
	must("mkdir "+target, os.MkdirAll(target, 0o755))
	must("mount "+target, syscall.Mount(source, target, kind, flags, data))
}

func loadModules() {
	names, _ := filepath.Glob("/modules/*.ko") // The build numbers them in the order they depend on each other.
	for _, name := range names {
		file, err := os.Open(name)
		must(name, err)
		empty := []byte{0}
		_, _, code := syscall.Syscall(313 /* finit_module, amd64 */, file.Fd(), uintptr(unsafe.Pointer(&empty[0])), 0)
		file.Close()
		if code != 0 && code != syscall.EEXIST {
			panic(fmt.Sprintf("%s: %v", name, code))
		}
	}
}

func device(name string, major, minor int, mode uint32) {
	path := filepath.Join(root, "dev", name)
	must(name, syscall.Mknod(path, syscall.S_IFCHR|mode, major<<8|minor))
	must(name, os.Chmod(path, os.FileMode(mode)))
}

func open() *port {
	for attempt := 0; ; attempt++ {
		names, _ := filepath.Glob("/dev/vport*")
		if len(names) > 0 {
			file, err := os.OpenFile(names[0], os.O_RDWR, 0)
			if err == nil {
				return &port{in: bufio.NewReaderSize(file, 256*1024), out: file}
			}
		}
		if attempt > 1000 {
			panic("no port")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func prepare(o opening) {
	now := syscall.NsecToTimeval(o.Now * int64(time.Millisecond))
	must("clock", syscall.Settimeofday(&now))
	const quiet = syscall.MS_NOSUID | syscall.MS_NODEV
	must("mkdir", os.MkdirAll(root, 0o755))
	var err error
	for attempt := 0; attempt < 1000; attempt++ {
		if err = syscall.Mount("/dev/vda", root, "ext4", syscall.MS_RDONLY|quiet, "noload"); err == nil {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	must("image", err)
	mount("proc", root+"/proc", "proc", quiet|syscall.MS_NOEXEC, "")
	mount("dev", root+"/dev", "tmpfs", syscall.MS_NOSUID|syscall.MS_NOEXEC, "mode=755,size=64k")
	device("null", 1, 3, 0o666)
	device("zero", 1, 5, 0o666)
	device("full", 1, 7, 0o666)
	device("random", 1, 8, 0o666)
	device("urandom", 1, 9, 0o666)
	for name, target := range map[string]string{"fd": "/proc/self/fd", "stdin": "/proc/self/fd/0", "stdout": "/proc/self/fd/1", "stderr": "/proc/self/fd/2"} {
		must(name, os.Symlink(target, filepath.Join(root, "dev", name)))
	}
	mount("shm", root+"/dev/shm", "tmpfs", quiet|syscall.MS_NOEXEC, "mode=1777,size=64m")
	work, tmp := uintptr(quiet), uintptr(quiet)
	if !o.Limits.Execute {
		work, tmp = work|syscall.MS_NOEXEC, tmp|syscall.MS_NOEXEC
	}
	mount("work", root+"/work", "tmpfs", work, fmt.Sprintf("mode=1777,size=%dm", o.Limits.WorkMiB))
	mount("tmp", root+"/tmp", "tmpfs", tmp, fmt.Sprintf("mode=1777,size=%dm", o.Limits.TmpMiB))
	mount("vector", root+"/vector", "tmpfs", quiet|syscall.MS_NOEXEC, "mode=755,size=4m")

	must("controllers", os.WriteFile("/sys/fs/cgroup/cgroup.subtree_control", []byte("+memory +pids"), 0))
	must("job", os.Mkdir(job, 0o755))
	must("memory", os.WriteFile(job+"/memory.max", []byte(strconv.Itoa(o.Limits.MemoryMiB*1024*1024)), 0))
	must("pids", os.WriteFile(job+"/pids.max", []byte(strconv.Itoa(o.Limits.Pids)), 0))
	// Runtimes size themselves from these files.
	mount("sys", root+"/sys", "tmpfs", quiet|syscall.MS_NOEXEC, "mode=755,size=64k")
	mount("cgroup", root+"/sys/fs/cgroup", "cgroup2", quiet|syscall.MS_NOEXEC|syscall.MS_RDONLY, "")

	os.WriteFile("/proc/sys/user/max_user_namespaces", []byte("0"), 0)
	must("open files", syscall.Setrlimit(syscall.RLIMIT_NOFILE, &syscall.Rlimit{Cur: uint64(o.Limits.OpenFiles), Max: uint64(o.Limits.OpenFiles)}))
	must("core", syscall.Setrlimit(syscall.RLIMIT_CORE, &syscall.Rlimit{}))
	if _, _, code := syscall.AllThreadsSyscall(syscall.SYS_PRCTL, 38 /* PR_SET_NO_NEW_PRIVS */, 1, 0); code != 0 {
		panic(code)
	}
}

var killed = regexp.MustCompile(`(?m)^oom_kill (\d+)$`)

func outOfMemory() bool {
	events, _ := os.ReadFile(job + "/memory.events")
	found := killed.FindSubmatch(events)
	return found != nil && string(found[1]) != "0"
}

func run(p *port, c command, env []string, group int) error {
	stdout, stderr := &output{port: p, kind: 'o', left: c.Limit}, &output{port: p, kind: 'e', left: c.Limit}
	cmd := &exec.Cmd{Path: "/bin/sh", Args: append([]string{"sh", "-c", `exec "$@"`, "sh"}, c.Args...), Dir: c.Cwd, Env: env, Stdout: stdout, Stderr: stderr,
		// A process left behind may keep the output open. The command is over when its own process is.
		WaitDelay: time.Second, SysProcAttr: &syscall.SysProcAttr{Chroot: root, Setsid: true}}
	if c.As != "trusted" {
		cmd.SysProcAttr.Credential = &syscall.Credential{Uid: submission, Gid: submission}
		cmd.SysProcAttr.UseCgroupFD, cmd.SysProcAttr.CgroupFD = true, group
	}
	reader, writer := io.Pipe()
	if c.Input {
		cmd.Stdin = reader
	}
	start := cmd.Start()
	fed := make(chan error, 1)
	go func() {
		for c.Input {
			kind, body, err := p.read()
			if err != nil {
				fed <- err
				return
			}
			if kind == 'E' {
				break
			}
			if kind != 'D' {
				fed <- errors.New("unexpected frame")
				return
			}
			writer.Write(body) // Fails once the command stops reading; the rest is read and dropped.
		}
		writer.Close()
		fed <- nil
	}()
	code := 126
	if start == nil {
		cmd.Wait()
		status := cmd.ProcessState.Sys().(syscall.WaitStatus)
		code = status.ExitStatus()
		if status.Signaled() {
			code = 128 + int(status.Signal())
		}
	} else {
		fmt.Fprintf(stderr, "%v\n", start)
	}
	reader.Close()
	if err := <-fed; err != nil {
		return err
	}
	return p.json('x', ending{Code: code, Truncated: stdout.truncated || stderr.truncated, OutOfMemory: code != 0 && outOfMemory()})
}

func main() {
	mount("proc", "/proc", "proc", 0, "")
	mount("sys", "/sys", "sysfs", 0, "")
	mount("cgroup", "/sys/fs/cgroup", "cgroup2", 0, "")
	mount("dev", "/dev", "devtmpfs", 0, "")
	loadModules()
	p := open()
	defer func() {
		if problem := recover(); problem != nil {
			p.json('F', map[string]string{"message": strings.TrimSpace(fmt.Sprint(problem))})
			time.Sleep(time.Second)
		}
		syscall.Reboot(syscall.LINUX_REBOOT_CMD_POWER_OFF)
	}()
	kind, body, err := p.read()
	must("opening", err)
	var o opening
	if kind != 'O' || json.Unmarshal(body, &o) != nil {
		panic("the first frame does not open a sandbox")
	}
	prepare(o)
	group, err := os.Open(job)
	must("job", err)
	must("ready", p.json('R', map[string]string{}))
	for {
		kind, body, err := p.read()
		must("command", err)
		var c command
		if kind != 'C' || json.Unmarshal(body, &c) != nil {
			panic("unexpected frame")
		}
		must("command", run(p, c, o.Env, int(group.Fd())))
	}
}
