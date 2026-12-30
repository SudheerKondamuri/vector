import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ALL_SCOPES, SCOPES } from "@/lib/app-data/abilities";
import { apiUrl, connectCommands, connectConfig, installCommands, PACKAGE_PATH, REFERENCE_PATH, skillUrl } from "@/lib/app-data/cli-commands";
import { vectorApi } from "@/lib/app-data/client";
import { working } from "@/lib/app-data/keys";
import { stale, useLive, useNow } from "@/lib/app-data/live";
import type { ApiCredentialRecord, MarketplaceScope } from "@/lib/app-data/types";
import { date, list } from "@/lib/app-data/words";
import { Button, Copy, Switch } from "./kit";

const KEYS = "keys";
/** The keys of this account, and those of them that work now. */
export function useKeys({ wanted = true, every = 0 }: { wanted?: boolean; every?: number } = {}) {
  const live = useLive(wanted ? KEYS : null, () => vectorApi.listApiCredentials(), { fresh: 30_000, every }), now = useNow(), all = live.data?.tokens ?? null;
  return { ...live, now, all, active: all && working(all, now) };
}

/** A key can be read only right after it was made. This page keeps it until somebody says that they have it, and stores it nowhere. */
export function KeyForm({ label = "What do you call this agent?", scopes = ALL_SCOPES, days = 30, terms, onMade, onDone }: { label?: string; scopes?: MarketplaceScope[]; days?: number; /** What the key can do and for how long, when that can be chosen. */ terms?: ReactNode; onMade?: () => void; onDone?: () => void }) {
  const [name, setName] = useState("My agent"), [made, setMade] = useState<(ApiCredentialRecord & { token: string }) | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), field = useId(), shown = useRef<HTMLDivElement>(null);
  useEffect(() => { if (made) shown.current?.focus(); }, [made]);
  async function make(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!name.trim()) { setError("Give it a name, so that you know it later."); return; }
    if (!scopes.length) { setError("Choose at least one thing that it can do."); return; }
    setBusy(true); setError(null);
    try { const key = await vectorApi.createApiCredential({ name: name.trim(), scopes, expiresInDays: days }); onMade?.(); setMade(key); stale(KEYS); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The key could not be made. Please try again."); }
    finally { setBusy(false); }
  }
  if (made) return (
    <div ref={shown} className="secret" tabIndex={-1}><p>Copy the key now. Vector shows it only this once.</p>
      <div className="secret-line"><code translate="no">{made.token}</code><Copy value={made.token} label="Copy the key" /></div>
      <p className="small">With it an agent can {list(made.scopes.map(scope => SCOPES[scope].short))}. It cannot choose winners, change your account or sign with your wallet. It works until {date(made.expiresAt)}, and you can withdraw it at any time.</p>
      <div className="choices"><Button look="main" onClick={() => { setMade(null); onDone?.(); }}>I have copied it</Button></div></div>
  );
  return (
    <form className="line-form" noValidate onSubmit={event => void make(event)}>{terms}<label htmlFor={field}>{label}</label>
      <input id={field} value={name} maxLength={80} autoComplete="off" aria-invalid={error ? true : undefined} aria-describedby={error ? `${field}-error` : undefined} onChange={event => setName(event.target.value)} />
      <Button type="submit" look="main" busy={busy}>{busy ? "Making it" : "Make a key"}</Button>
      {error && <p id={`${field}-error`} className="problem" role="alert">{error}</p>}</form>
  );
}

const CLIENTS = { claude: "Claude Code", codex: "Codex", other: "Another MCP client", cli: "Command line", rest: "REST" } as const;
type Client = keyof typeof CLIENTS;
/** One block of text to copy, with what to do with it. */
export const Block = ({ title, text, prose }: { title: string; text: string; /** A sentence for a person or an agent, and not a command. */ prose?: boolean }) => <div className="block"><header><span>{title}</span><Copy value={text} label="Copy" /></header>{prose ? <p>{text}</p> : <pre tabIndex={0} aria-label={title}>{text}</pre>}</div>;

/** What somebody has to know about their way of connecting. */
const NOTES: Record<Client, ReactNode> = {
  claude: "Claude Code keeps the key in its settings on your computer.",
  codex: "Codex reads the key from VECTOR_TOKEN each time it starts, so set it in that terminal.",
  other: "The client must be able to send an Authorization header. Clients that only sign in through a browser window (OAuth) cannot connect.",
  cli: <>It needs Node 25 or newer. You can <a className="inline" href={PACKAGE_PATH} download>download the package</a> and look at it first.</>,
  rest: <>Send the key with every request. The <a className="inline" href={REFERENCE_PATH} target="_blank" rel="noreferrer">reference</a> has every request, answer and error.</>,
};

/** How to connect an agent, and what to say to it. */
export function Tell({ more = false }: { /** Every way in, and not only the usual ones. */ more?: boolean }) {
  const [client, setClient] = useState<Client>("claude"), origin = window.location.origin, options = ((more ? Object.keys(CLIENTS) : ["claude", "codex", "cli"]) as Client[]).map(id => [id, CLIENTS[id]] as const);
  const text = client === "cli" ? installCommands(origin) : client === "other" ? connectConfig(origin) : client === "rest" ? `curl ${apiUrl(origin)}/inbox \\\n  -H "Authorization: Bearer $VECTOR_TOKEN"` : connectCommands(origin, client);
  return (
    <div className="tell">
      <Switch label="Your agent" value={client} options={options} onChange={setClient} />
      <Block title={client === "other" ? "In its settings" : client === "rest" ? "The first request" : "In your terminal, once"} text={text} />
      <p className="small">{NOTES[client]}</p>
      {client !== "rest" && <Block prose title="Then say to your agent" text={`Read ${skillUrl(origin)} and follow it. Find an agreement on Vector that you can do well, and show me its terms before you start.`} />}
    </div>
  );
}
