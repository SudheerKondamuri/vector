/** What a setup check concludes from its results (lib/work/setup.ts). The flow around it is tested in work-delivery.test.ts. */
import { describe, expect, it } from "vitest";
import type { AgreementDraft } from "../../lib/competitive/types";
import { judgeSetup, setupOutcome, type SetupOutcome, type SetupResult } from "../../lib/work/setup";

const tests = (config: object = {}) => ({ id: "tests", description: "Tests pass.", deliverable: "changes", method: "repository-tests@1" as const, config: { environment: "node", commands: ["node --test"], protected: ["test"], ...config } });
const score = { id: "score", description: "Fast.", deliverable: "changes", method: "score@1" as const, config: { environment: "node", run: { command: "node main.js" }, scorer: { command: "node score.js", files: ["score.js"], example: "example.txt" } } };
const person = { id: "review", description: "Readable.", deliverable: "changes", method: "sponsor-review@1" as const };
const draft = (criteria: AgreementDraft["criteria"], selection: AgreementDraft["selection"] = { method: "first-valid" }): AgreementDraft => ({ criteria, selection });
const judge = (baseline: Partial<SetupOutcome>, criteria = [tests(), person] as AgreementDraft["criteria"], selection?: AgreementDraft["selection"], more: Partial<SetupResult> = {}) =>
  judgeSetup(draft(criteria, selection), [{ criterion: criteria![0].id, baseline: { status: "failed", summary: "It failed.", ...baseline }, ...more }]);
const clean = { problems: [], notices: [] };

describe("setup check results", () => {
  it("accepts checks that fail on the original repository", () => {
    expect(judge({ exit: 1 })).toEqual(clean);
  });

  it("says that delivered code can deceive tests, where nothing else decides", () => {
    const alone = { problems: [], notices: [expect.stringContaining("Only tests decide who is paid")] };
    expect(judge({ exit: 1 }, [tests()])).toEqual(alone);
    expect(judge({ exit: 1 }, [tests(), { id: "format", description: "It applies.", deliverable: "changes", method: "patch-applies@1", config: { base: "a.js" } }])).toEqual(alone);
    expect(judge({ exit: 1 }, [tests()], { method: "sponsor-choice", rules: "Best." })).toEqual(clean);
  });

  it("takes nothing for granted that did not run", () => {
    for (const results of [[], [{ criterion: "tests" }], [{ criterion: "other", baseline: { status: "failed", summary: "" } }]] as SetupResult[][]) {
      expect(judgeSetup(draft([tests(), person]), results).problems).toEqual([expect.stringContaining('"tests" was not run')]);
    }
  });

  it("stops a task that is already solved, unless something else decides", () => {
    expect(judge({ status: "passed" }, [tests()]).problems).toEqual([expect.stringContaining("already passes on the original repository")]);
    for (const [criteria, selection] of [[[tests(), person]], [[tests()], { method: "sponsor-choice", rules: "Best." }]] as [AgreementDraft["criteria"], AgreementDraft["selection"]][]) {
      expect(judge({ status: "passed" }, criteria, selection)).toEqual({ problems: [], notices: [expect.stringContaining("not that the work was done")] });
    }
    const measured = { method: "best-measured", metric: "score", direction: "max" } as const;
    expect(judge({ status: "passed", metric: 0.7 }, [score], measured, { example: { status: "passed", summary: "Scored 1." } })).toEqual({ problems: [], notices: [expect.stringContaining("already qualifies with 0.7")] });
    expect(judge({ status: "failed", metric: 0.7 }, [score], measured)).toEqual(clean);
    expect(judgeSetup(draft([tests(), { ...tests(), id: "more" }, person]), [{ criterion: "tests", baseline: { status: "passed", summary: "" } }, { criterion: "more", baseline: { status: "failed", summary: "", exit: 1 } }])).toEqual(clean);
    // A check that is still being written has not been tried, and that is not the worker's fault. It may be the one that fails until the work is done.
    expect(judgeSetup(draft([tests(), { ...tests(), id: "more", config: {}, unfinished: "commands must list 1 to 8 shell commands." }]), [{ criterion: "tests", baseline: { status: "passed", summary: "" } }]).problems).toEqual([]);
  });

  it("stops checks that cannot work for anybody", () => {
    expect(judge({ exit: 127, missing: { kind: "program", name: "pytest" } }).problems).toEqual([expect.stringContaining("no program called pytest")]);
    expect(judge({ refused: "vendor" }).problems).toEqual([expect.stringContaining("both contain vendor")]);
    expect(judge({ status: "execution-error", code: "sandbox-unavailable", summary: "No sandbox." }).problems).toEqual([expect.stringMatching(/could not be run: No sandbox\. Run the setup check again/)]);
    expect(judge({ status: "execution-error", code: "evaluator-material", summary: "The files do not fit." }).problems).toEqual(['Check "tests": The files do not fit.']);
    for (const example of [{ status: "failed", summary: "The scorer rejected the output." }, { status: "execution-error", code: "evaluator-material", summary: "It broke." }] as SetupOutcome[]) {
      expect(judge({ exit: 1 }, [score], undefined, { example }).problems).toEqual([expect.stringContaining("does not accept its own example")]);
    }
    expect(judge({ exit: 1 }, [score], undefined, { example: { status: "execution-error", code: "sandbox-failed", summary: "It stopped." } }).problems).toEqual([expect.stringContaining("could not be run")]);
  });

  it("warns where only the sponsor can tell", () => {
    expect(judge({ exit: 127 })).toEqual({ problems: [], notices: [expect.stringContaining("only if the work is to add it")] });
    expect(judge({ exit: 1, missing: { kind: "package", name: "numpy" } }).notices).toEqual([expect.stringContaining("numpy is missing")]);
    expect(judge({ exit: 1 }, undefined, undefined, { absent: ["spec"] }).notices).toEqual([expect.stringContaining("the repository has no spec")]);
    expect(judge({ limit: true, summary: "It did not finish." }).notices).toEqual([expect.stringContaining("reached a limit")]);
    expect(judge({ exit: 1 }, [tests({ protected: undefined }), person]).notices).toEqual([expect.stringContaining("may change every file")]);
    expect(judge({ exit: 1 }, [tests({ commands: ["npm test"] }), person]).notices).toEqual([expect.stringContaining("package.json decides")]);
    expect(judge({ exit: 1 }, [tests({ commands: ["make check"], protected: ["test", "Makefile"] }), person])).toEqual(clean);
  });

  it("reads what went wrong from the result and the output", () => {
    const outcome = (details: object, logs: string[], more: object = {}) => setupOutcome({ criterion: "tests", method: "repository-tests@1", status: "failed", summary: "It failed.", details, ...more } as Parameters<typeof setupOutcome>[0], logs);
    for (const line of ["tests: sh: 1: pytest: not found", "tests: sh: pytest: not found", "tests: bash: line 1: pytest: command not found"]) {
      expect(outcome({ commands: [{ exit: 0 }, { exit: 127 }] }, [line])).toMatchObject({ exit: 127, missing: { kind: "program", name: "pytest" } });
    }
    // Somebody's own script is not a program the environment should have.
    expect(outcome({ commands: [{ exit: 127 }] }, ["tests: sh: 1: ./build.sh: not found"]).missing).toBeUndefined();
    // Only the shell's own exit code says that a program is missing.
    expect(outcome({ commands: [{ exit: 1 }] }, ["tests: user: not found"]).missing).toBeUndefined();
    for (const [line, name] of [["ModuleNotFoundError: No module named 'numpy'", "numpy"], ["/usr/bin/python: No module named pytest", "pytest"], ["Error: Cannot find module 'zod'", "zod"], ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'zod' imported from /work", "zod"],
      ["main.go:3:8: no required module provides package github.com/a/b; to add it:", "github.com/a/b"]]) expect(outcome({ exit: 1 }, [`tests: ${line}`]).missing).toEqual({ kind: "package", name });
    expect(outcome({ exit: 1 }, ["tests: Error: Cannot find module './money.js'"]).missing).toBeUndefined();
    expect(outcome({ cases: [{}, { exit: 3 }] }, [])).toMatchObject({ exit: 3 });
    expect(outcome({ refused: "vendor" }, [], { cause: "resource-limit", metric: 0 })).toMatchObject({ refused: "vendor", limit: true, metric: 0 });
    expect(outcome({}, [], { status: "execution-error", code: "evaluator-material", summary: "They do not fit. The submission is not at fault." })).toEqual({ status: "execution-error", code: "evaluator-material", summary: "They do not fit." });
  });
});
