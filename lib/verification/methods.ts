/** Dependency-free identifiers shared by the server, the worker and client components. */
export const ARTIFACT_FORMATS = ["json", "unified-diff", "text", "markdown", "csv"] as const;
export type ArtifactFormat = typeof ARTIFACT_FORMATS[number];

export const ADAPTER_IDS = ["sponsor-review@1", "artifact-format@1", "json-array-length@1", "json-schema@1", "csv-schema@1",
  "numeric-metric@1", "document-structure@1", "patch-applies@1", "node-test@1", "output-match@1",
  "repository-tests@1", "program-output@1", "score@1"] as const;
export type AdapterId = typeof ADAPTER_IDS[number];

/** Short labels for interfaces. The server's capability list is authoritative for availability. */
export const ADAPTER_LABELS: Record<AdapterId, string> = {
  "sponsor-review@1": "Human review", "artifact-format@1": "Format and integrity", "json-array-length@1": "JSON array length",
  "json-schema@1": "JSON Schema", "csv-schema@1": "CSV schema", "numeric-metric@1": "Numeric metric",
  "document-structure@1": "Document structure", "patch-applies@1": "Patch applies", "node-test@1": "Node.js tests (sandboxed)",
  "output-match@1": "Output comparison",
  "repository-tests@1": "Repository tests", "program-output@1": "Program output", "score@1": "Score",
};
