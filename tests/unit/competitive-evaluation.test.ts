import { describe, expect, it } from "vitest";
import { automatedCriterion, decodeArtifact } from "../../lib/competitive/evaluation";

describe("general-purpose competitive evidence", () => {
  it("measures a top-level JSON array and preserves the evaluation scope", () => {
    expect(automatedCriterion("json-array-length@1", "json", Buffer.from("[1,2,3]"))).toMatchObject({ status: "passed", metric: 3 });
    expect(automatedCriterion("json-array-length@1", "json", Buffer.from('{"count":3}'))).toMatchObject({ status: "failed" });
  });

  it("distinguishes inert source format, CSV and malformed input", () => {
    expect(automatedCriterion("artifact-format@1", "csv", Buffer.from('name,value\n"a,b",1\n'))).toMatchObject({ status: "passed" });
    expect(automatedCriterion("artifact-format@1", "csv", Buffer.from('a,b\n1,2,3'))).toMatchObject({ status: "failed" });
    expect(automatedCriterion("artifact-format@1", "markdown", Buffer.from("# Report\n<script>alert(1)</script>"))).toMatchObject({ status: "passed" });
    expect(() => decodeArtifact("aGVsbG9")).toThrow();
  });
});
