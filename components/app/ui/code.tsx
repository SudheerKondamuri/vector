import { Copy } from "./kit";

/** Commands or data to take along. Without a title it is one short line. */
export function Code({ title, value, label }: { title?: string; value: string; /** What a screen reader calls it. */ label?: string }) {
  if (!title) return <div className="code" data-one=""><pre tabIndex={0} aria-label={label}>{value}</pre><Copy value={value} /></div>;
  return <div className="code"><header><span>{title}</span><Copy value={value} /></header><pre tabIndex={0} aria-label={label ?? title}>{value}</pre></div>;
}
