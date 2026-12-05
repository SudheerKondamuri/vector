import { evaluatePure, type EvaluationInput } from "../lib/verification/engine.ts";

// Bounded child process for pure (non-executing) adapters. It receives only committed data on stdin.
let size = 0;
const chunks: Buffer[] = [];
for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
  size += chunk.byteLength;
  if (size > 16 * 1024 * 1024) throw new Error("Evaluation request exceeded its byte budget.");
  chunks.push(chunk);
}
const input = JSON.parse(Buffer.concat(chunks).toString("utf8")) as EvaluationInput;
process.stdout.write(JSON.stringify(evaluatePure(input)));
