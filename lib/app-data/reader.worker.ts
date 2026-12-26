/** Runs `readable` beside the page, so that a file which keeps it busy for long cannot freeze the page. */
import { readable, type Readable, type ReadableKind } from "./reader.ts";

addEventListener("message", ({ data }: MessageEvent<{ kind: ReadableKind; text: string }>) => {
  let answer: Readable | null = null;
  try { answer = readable(data.kind, data.text); } catch { /* It is not what its name says, or nested too deeply. */ }
  postMessage(answer);
});
postMessage("ready");
