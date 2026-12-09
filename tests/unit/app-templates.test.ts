/** Every agreement template must survive the server's draft and commit validation once the sponsor fills the schedule. */
import { describe, expect, it, vi } from "vitest";
import { availableTemplates, TASK_TEMPLATES } from "../../lib/app-data/templates";
import { checkCriterionInputs, completeDraft, draftInput } from "../../lib/competitive/validation";
import { adapter } from "../../lib/verification/adapters";

describe("agreement templates", () => {
  it.each(TASK_TEMPLATES.map(template => [template.id, template] as const))("%s validates as a draft and commits once completed", (_id, template) => {
    vi.stubEnv("VECTOR_VERIFICATION_SANDBOX", "docker");
    vi.stubEnv("VECTOR_SANDBOX_IMAGE", `node@sha256:${"a".repeat(64)}`);
    const draft = draftInput({ ...template.draft, capacity: 3, reviewHours: 24, challengeHours: 24, rewardAtomic: "1000000",
      submissionDeadline: new Date(Date.now() + 7 * 86_400_000).toISOString(), primaryReviewerId: "reviewer-a", backupReviewerId: "reviewer-b" });
    const complete = completeDraft(draft);
    for (const criterion of complete.criteria) expect(() => adapter(criterion.method).config(criterion.config)).not.toThrow();
    // Templates name the inputs a criterion reads (node-test files) so the reminder and the commit check agree.
    const needed = complete.criteria.flatMap(criterion => adapter(criterion.method).inputNames?.(adapter(criterion.method).config(criterion.config)) ?? []);
    expect(() => checkCriterionInputs(complete.criteria, needed.map(name => ({ name, format: "text" as const })))).not.toThrow();
    vi.unstubAllEnvs();
  });

  it("hides a template whose adapter this deployment cannot run", () => {
    const ids = (adapters: { id: string; available: boolean }[]) => availableTemplates(adapters).map(template => template.id);
    expect(ids([{ id: "node-test@1", available: false }])).not.toContain("code-fix-tests");
    expect(ids([{ id: "node-test@1", available: true }])).toContain("code-fix-tests");
    expect(ids([])).toEqual(TASK_TEMPLATES.filter(template => !template.requires).map(template => template.id));
  });
});
