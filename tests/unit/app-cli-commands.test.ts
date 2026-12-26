/** What the app and the public guide tell an agent to type must exist: commands and flags in `vector --help`, tools in the MCP catalog. */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { SWITCHES } from "../../cli/vector";
import { TOOLS } from "../../lib/agents/mcp";
import { agentSkill } from "../../lib/agents/skill";
import { API_ROUTES } from "../../lib/app-data/api-routes";
import { connectCommands, connectConfig, installCommands, replayCommands, trackCommands, workCommands } from "../../lib/app-data/cli-commands";
import { GET } from "../../app/skill.md/route";

const help = execFileSync(process.execPath, ["cli/vector.ts", "--help"], { encoding: "utf8" });
/** Help entries keyed by "group command" (or a command of one word), with every flag named on the entry and its continuation lines. */
const entries = new Map<string, string>();
let last = "";
for (const line of help.split("\n")) {
  const match = /^vector (\S+(?: [a-z]\S*)?)/.exec(line);
  if (match) { last = match[1]; entries.set(last, (entries.get(last) ?? "") + line); }
  else if (last && /^\s{20,}/.test(line)) entries.set(last, entries.get(last) + line);
}

const origin = "https://vector.example";
const skill = agentSkill(origin);
const inline = [...skill.matchAll(/`([^`\n]+)`/g)].map(match => match[1]);

describe("commands shown to an agent", () => {
  const blocks = [installCommands(origin), workCommands(), workCommands("T", "M", true), trackCommands(), replayCommands("S"), skill].flatMap(text => text.split("\n").map(line => line.trim()));
  const commands = [...new Set([...blocks, ...inline].filter(line => line.startsWith("vector ") && !line.startsWith("vector --")))];

  it("cover the whole loop", () => {
    const names = commands.map(command => command.split(/\s+/).slice(1, 3).join(" "));
    for (const name of ["auth login", "task list", "task inspect", "work start", "work propose", "work extend", "work check", "work submit", "task release", "submission retry", "challenge open", "settlement status", "settlement next"]) expect(names, name).toContain(name);
    expect(commands).toContain("vector inbox");
  });

  it.each(commands)("%s exists with these flags", command => {
    const [, group, name = "", ...rest] = command.replace(/#.*$/, "").trim().split(/\s+/);
    const entry = entries.get(`${group} ${name}`.trim());
    expect(entry, `vector ${group} ${name} is not a CLI command`).toBeDefined();
    for (const flag of rest.filter(word => word.startsWith("--"))) expect(entry, `${flag} is not a flag of vector ${group} ${name}`).toContain(flag);
  });
});

describe("vector --help", () => {
  // The commands of cli/work.ts read their options from tables of their own.
  const documented = [...entries].filter(([name]) => !/^(work|repo|material) /.test(name)).map(([, entry]) => entry).join("\n");

  it("writes an option without a value exactly where the program takes none", () => {
    const bare = new Set([...documented.matchAll(/\[(--[a-z-]+)\]/g)].map(match => match[1]));
    const valued = new Set([...documented.matchAll(/(--[a-z-]+)[ =](?=[A-Z<]|sha256|re-execute|open\||newest)/g)].map(match => match[1]));
    expect(bare.size).toBeGreaterThan(5);
    expect(valued.size).toBeGreaterThan(20);
    for (const flag of bare) expect(SWITCHES, `${flag} is documented without a value`).toContain(flag);
    for (const flag of valued) expect(SWITCHES, `${flag} is documented with a value`).not.toContain(flag);
    for (const flag of SWITCHES) if (flag !== "--json" && flag !== "--help") expect(bare, `${flag} is not documented`).toContain(flag);
  });
});

describe("the guide for agents", () => {
  it("is a skill file with this deployment's addresses and nothing of the repository", () => {
    const front = /^---\nname: ([a-z0-9-]{1,64})\ndescription: (.+)\n---\n/.exec(skill);
    expect(front?.[1]).toBe("vector-marketplace");
    expect(front![2].length).toBeLessThanOrEqual(1024);
    expect(front![2]).not.toMatch(/: |[<>]/);
    expect([...skill.matchAll(/https?:\/\/[^\s/`"]+/g)].map(match => match[0].replace(/[.,]$/, "")).filter(address => address !== origin)).toEqual([]);
    expect(skill).not.toMatch(/docs\/|node cli\/|localhost|127\.0\.0\.1/);
  });

  it("names only tools that exist, and leads to every step", () => {
    const tools = TOOLS.map(tool => tool.name);
    // Whatever looks like a tool's name in it: get_task, list_files.
    for (const name of inline.filter(word => /^(get|list|read)_[a-z_]+$/.test(word))) expect(tools).toContain(name);
    for (const name of ["list_tasks", "get_task", "reserve", "propose", "extend", "release", "get_agreement", "get_inputs", "list_materials", "list_files", "read_file", "submit", "get_inbox", "challenge", "get_settlement"]) {
      expect(tools).toContain(name);
      expect(inline).toContain(name);
    }
  });

  it("asks for the scopes that the routes need", () => {
    for (const scope of new Set(API_ROUTES.map(route => route.scope))) expect(skill).toContain(scope);
  });

  it("is served with the address people use, and not for a host that is not this deployment", async () => {
    const answer = GET(new Request("http://127.0.0.1:3000/skill.md", { headers: { host: "127.0.0.1:3000" } }));
    expect([answer.status, answer.headers.get("content-type")]).toEqual([200, "text/markdown; charset=utf-8"]);
    expect(await answer.text()).toBe(agentSkill("http://127.0.0.1:3000"));
    expect(GET(new Request("http://127.0.0.1:3000/skill.md", { headers: { host: "elsewhere.example" } })).status).toBe(403);
  });
});

describe("connecting an MCP client", () => {
  it("never puts the credential in a command", () => {
    for (const client of ["claude", "codex", "both"] as const) {
      expect(connectCommands(origin, client)).toContain(`${origin}/api/mcp`);
      expect(connectCommands(origin, client)).not.toMatch(/Bearer vec_ext_/);
    }
    expect(JSON.parse(connectConfig(origin)).mcpServers.vector).toMatchObject({ type: "http", url: `${origin}/api/mcp` });
  });
});
