import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CATALOG } from "../../lib/agents/mcp";
import { ALL_SCOPES, CHECK_GROUPS, CHECKS, COMMANDS, GROUPS, REQUESTS, TOOLS } from "../../lib/app-data/abilities";
import { notesOf, stepOf, STEPS, tookOf, WAYS, type Recording, type Step } from "../../lib/app-data/recorded";
import { capabilityList } from "../../lib/verification/adapters";

const help = execFileSync(process.execPath, ["cli/vector.ts", "--help"], { encoding: "utf8" });

describe("what a key can do", () => {
  it("lists every function of the MCP server once, and says which ones change something", () => {
    expect(TOOLS.map(item => item.name).sort()).toEqual(CATALOG.map(item => item.name).sort());
    for (const tool of CATALOG) expect([tool.name, Boolean(TOOLS.find(item => item.name === tool.name)!.changes)]).toEqual([tool.name, !tool.annotations.readOnlyHint]);
  });
  it("lists commands that exist", () => {
    for (const { name } of COMMANDS) expect(help.split("\n").some(line => line === name || line.startsWith(`${name} `)), name).toBe(true);
    expect(new Set(COMMANDS.map(item => item.name)).size).toBe(COMMANDS.length);
  });
  it("sorts everything into the same groups", () => {
    for (const all of [TOOLS, COMMANDS, REQUESTS]) for (const group of GROUPS) expect(all.some(item => item.group === group), group).toBe(true);
    expect(REQUESTS.every(item => Boolean(item.changes) === !item.name.startsWith("GET ") && ALL_SCOPES.includes(item.scope!))).toBe(true);
  });
  it("describes every check that the server knows, and no other", () => {
    expect(Object.keys(CHECKS).sort()).toEqual(capabilityList(true).map(item => item.id).sort());
    expect(new Set(Object.values(CHECKS).map(item => item.group))).toEqual(new Set(CHECK_GROUPS));
  });
});

describe("the recorded session", () => {
  const raw = readFileSync("public/recorded/session.json", "utf8"), { session, title, recordedAt } = JSON.parse(raw) as Recording, lines = (got: string) => got.replace(/\n+$/, "").split("\n");
  it("has all seven steps in every way, and starts and ends with the same ones", () => {
    expect(title).toBeTruthy(); expect(Number.isNaN(Date.parse(recordedAt))).toBe(false);
    for (const [way] of WAYS) { expect(session[way].map(call => call.step).sort()).toEqual(Object.keys(STEPS).sort()); expect([session[way][0].step, session[way].at(-1)!.step]).toEqual(["inbox", "verdict"]); expect(tookOf(session[way])).toBeGreaterThan(0); }
  });
  it("contains no key, no account and no local address", () => {
    expect(raw).not.toMatch(/vec_ext_\w|@example\.test|127\.0\.0\.1|localhost|\/tmp\/|\/home\//);
  });
  it("uses functions, commands and requests that exist", () => {
    for (const call of session.mcp) expect(TOOLS.map(item => item.name)).toContain(JSON.parse(call.sent).name);
    for (const call of session.cli.filter(item => item.sent.startsWith("vector "))) expect(COMMANDS.some(item => call.sent.startsWith(item.name)), call.sent).toBe(true);
    const routes = REQUESTS.map(item => new RegExp(`^${item.name.replace(/:\w+/g, "[^/?]+")}$`));
    for (const call of session.rest) { const asked = call.sent.split("\n")[0].replace(" /api/marketplace/v2", " ").replace(/\?.*| HTTP.*/, ""); expect(routes.some(route => route.test(asked)), asked).toBe(true); }
  });
  it("says for itself what every step means, and points at the lines that show it", () => {
    const used = new Set<string>();
    for (const [way] of WAYS) for (const call of session[way]) {
      const notes = notesOf(call.step, lines(call.got)); expect(notes.length, `${way} ${call.step}`).toBeGreaterThan(0); expect(notes.map(note => note.line)).toEqual(notes.map(note => note.line).sort((a, b) => a - b)); notes.forEach(note => used.add(note.says));
    }
    for (const step of Object.keys(STEPS) as Step[]) for (const [says] of STEPS[step].notes) expect(used, says).toContain(says);
  });
  it("sends nothing to Vector for what happens in the folder", () => {
    expect(session.cli.filter(call => !call.ms).map(call => call.step)).toEqual(["read", "check"]);
    expect(stepOf("cli", "check")).toEqual({ name: "Check the work", says: "The requirements run on your computer first. Nothing is sent." }); expect(stepOf("mcp", "check").name).toBe("Get the files"); expect(stepOf("cli", "read").name).toBe("Read the terms");
    for (const way of ["mcp", "rest"] as const) expect(session[way].every(call => call.ms)).toBe(true);
  });
});
