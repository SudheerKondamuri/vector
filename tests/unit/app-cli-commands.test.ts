/** The CLI commands the app shows and the agent instructions it downloads must exist in `vector --help`, flags included. */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { agentInstructions } from "../../lib/app-data/cli-commands";

const help = execFileSync(process.execPath, ["cli/vector.ts", "--help"], { encoding: "utf8" });
/** Help entries keyed by "group command", with every flag named on the entry and its continuation lines. */
const entries = new Map<string, string>();
let last = "";
for (const line of help.split("\n")) {
  const match = /^vector (\S+) (\S+)/.exec(line);
  if (match) { last = `${match[1]} ${match[2]}`; entries.set(last, (entries.get(last) ?? "") + line); }
  else if (last && /^\s{20,}/.test(line)) entries.set(last, entries.get(last) + line);
}

describe("CLI commands shown in the app", () => {
  const commands = agentInstructions("https://vector.example").split("\n").map(line => line.trim()).filter(line => line.startsWith("vector "));

  it("covers the whole agent loop", () => {
    expect(commands.length).toBeGreaterThanOrEqual(12);
  });

  it.each(commands)("%s exists with these flags", command => {
    const [, group, name, ...rest] = command.replace(/#.*$/, "").trim().split(/\s+/);
    const entry = entries.get(`${group} ${name}`);
    expect(entry, `vector ${group} ${name} is not a CLI command`).toBeDefined();
    for (const flag of rest.filter(word => word.startsWith("--"))) expect(entry, `${flag} is not a flag of vector ${group} ${name}`).toContain(flag);
  });
});
