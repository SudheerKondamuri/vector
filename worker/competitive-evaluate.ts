import { evaluateCriteria, type EvaluationInput } from "../lib/competitive/evaluation.ts";

let size = 0;
const chunks: Buffer[] = [];
for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
  size += chunk.byteLength;
  if (size > 6 * 1024 * 1024) throw new Error("Evaluation request exceeded its byte budget.");
  chunks.push(chunk);
}
const input = JSON.parse(Buffer.concat(chunks).toString("utf8")) as EvaluationInput;
process.stdout.write(JSON.stringify(evaluateCriteria(input)));
