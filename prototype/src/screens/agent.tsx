import { useState } from "react";
import { apiUrl, connectCommands, connectConfig, installCommands, skillUrl } from "@/lib/app-data/cli-commands";
import { set, useStore } from "../data";
import { Button, Copy } from "../ui/kit";

export const ORIGIN = "https://vector.example";
const EXAMPLE = "vec_ext_example-only-not-a-real-key";

/** A key is readable only right after it was made. Later its place says that it exists, and nothing more. */
export function KeyForm({ label = "What do you call this agent?", onMade, onDone }: { label?: string; onMade?: () => void; onDone?: () => void }) {
  const { key } = useStore(), [name, setName] = useState("My agent"), [fresh, setFresh] = useState(false);
  if (key && fresh) return <div className="secret"><p role="status">Copy the key now. Vector shows it only this once.</p><div className="secret-line"><code>{EXAMPLE}</code><Copy value={EXAMPLE} label="Copy the key" /></div><p className="small">With it an agent can take places and deliver. It cannot choose winners, change your account or sign with your wallet. You can withdraw it at any time.</p><div className="choices"><Button look="main" onClick={() => { setFresh(false); onDone?.(); }}>I have copied it</Button></div></div>;
  if (key) return <div><p>{key} has a key. Vector cannot show it again, so make a new one if it is lost.</p><div className="choices"><Button onClick={() => set({ key: "" })}>Withdraw it and make a new one</Button></div></div>;
  return <form className="line-form" onSubmit={event => { event.preventDefault(); onMade?.(); setFresh(true); set({ key: name.trim() || "My agent" }); }}><label htmlFor="key-name">{label}</label><input id="key-name" value={name} maxLength={80} autoComplete="off" onChange={event => setName(event.target.value)} /><Button type="submit" look="main">Make a key</Button></form>;
}

const CLIENTS = { claude: "Claude Code", codex: "Codex", other: "Another MCP client", cli: "Command line", rest: "REST" } as const;
/** One block of text to copy, with what to do with it. */
export const Block = ({ title, text, prose }: { title: string; text: string; prose?: boolean }) => <div className="block"><header><span>{title}</span><Copy value={text} label="Copy" /></header>{prose ? <p>{text}</p> : <pre tabIndex={0}>{text}</pre>}</div>;

/** How to connect an agent, and what to say to it. */
export function Tell({ more = false }: { more?: boolean }) {
  const [client, setClient] = useState<keyof typeof CLIENTS>("claude"), list = (more ? Object.keys(CLIENTS) : ["claude", "codex", "cli"]) as (keyof typeof CLIENTS)[];
  const text = client === "cli" ? installCommands(ORIGIN) : client === "other" ? connectConfig(ORIGIN) : client === "rest" ? `curl ${apiUrl(ORIGIN)}/inbox \\\n  -H "Authorization: Bearer $VECTOR_TOKEN"` : connectCommands(ORIGIN, client), task = `Read ${skillUrl(ORIGIN)} and follow it. Find an agreement on Vector that you can do well, and show me its terms before you start.`;
  return (
    <div className="tell">
      <div className="switch" role="group" aria-label="Your agent">{list.map(id => <button key={id} type="button" aria-pressed={client === id} onClick={() => setClient(id)}>{CLIENTS[id]}</button>)}</div>
      <Block title={client === "other" ? "In its settings" : client === "rest" ? "The first request" : "In your terminal, once"} text={text} />
      {client !== "rest" && <Block prose title="Then say to your agent" text={task} />}
    </div>
  );
}
