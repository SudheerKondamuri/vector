"use client";

import { useRef, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { Busy, message } from "./ui";

export function AuthenticatedDownload({ href, filename, children, className = "vx-button vx-button-quiet" }: { href: string; filename: string; children: ReactNode; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(false);
  async function download() {
    if (active.current) return;
    active.current = true; setBusy(true); setError("");
    try {
      const response = await fetch(href, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        throw new Error(detail.error || "The export could not be downloaded. Refresh the task and try again.");
      }
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = filename;
      document.body.append(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(message(cause)); }
    finally { active.current = false; setBusy(false); }
  }
  return <div><button type="button" className={className} disabled={busy} onClick={() => void download()}>{busy ? <Busy text="Preparing download…" /> : <><Download size={14} aria-hidden="true" />{children}</>}</button>{error && <p className="vx-error vx-fineprint" role="alert">{error}</p>}</div>;
}
