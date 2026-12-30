import type { Readable, ReadableKind } from "./reader";

const KINDS: Record<string, ReadableKind> = { md: "document", markdown: "document", csv: "table", tsv: "table", json: "json" };
/** How a file can be shown apart from its plain text, by its format or else by the end of its name. */
export const readableKind = (path: string, format?: string): ReadableKind | null => KINDS[format ?? ""] ?? KINDS[/\.([a-z]+)$/i.exec(path)?.[1].toLowerCase() ?? ""] ?? null;

/** What a separate thread makes of the text, or null: it is not what its name says, or it takes longer than a file that somebody means to be read. */
export function readAside(kind: ReadableKind, text: string): Promise<Readable | null> {
  return new Promise(resolve => {
    const worker = new Worker(new URL("./reader.worker.ts", import.meta.url));
    const finish = (value: Readable | null) => { clearTimeout(timer); worker.terminate(); resolve(value); };
    let timer = setTimeout(finish, 20_000, null);
    worker.onerror = () => finish(null);
    worker.onmessage = ({ data }: MessageEvent<Readable | null | "ready">) => {
      if (data !== "ready") return finish(data);
      clearTimeout(timer);
      timer = setTimeout(finish, 2_000, null);
      worker.postMessage({ kind, text });
    };
  });
}
