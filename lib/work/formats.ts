/** Deliverable kinds kept in the object store. Separate from the evaluator's text formats, whose code agreements commit to. */
export const LARGE_FORMATS = ["change-set", "file"] as const;
export type LargeFormat = typeof LARGE_FORMATS[number];
export const isLarge = (format: string): format is LargeFormat => (LARGE_FORMATS as readonly string[]).includes(format);
