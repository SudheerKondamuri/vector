import type { VectorTaskDetail } from "@/lib/vector/types";
import { Badge, Empty, External, date } from "./ui";
import { AuthenticatedDownload } from "./download";

export function TaskHistory({ detail }: { detail: VectorTaskDetail }) {
  const events = [...detail.events].sort((a, b) => b.at.localeCompare(a.at));
  return <section className="vx-panel">
    <div className="vx-panel-header">
      <div><h2>Complete work record</h2><p>Review, replay and settlement activity stays separate from the frozen submission evidence.</p></div>
      <AuthenticatedDownload href={`/api/vector/tasks/${detail.task.id}/history`} filename={`vector-history-${detail.task.id}.json`} className="vx-button vx-button-quiet vx-button-small">Export complete history</AuthenticatedDownload>
    </div>
    {events.length ? <>
      <p className="vx-fineprint">Showing the latest {events.length} events. The export includes every retained event, participant, transaction and saved replay comparison.</p>
      <ul className="vx-timeline">
        {events.map(event => <li key={event.id}>
          <div className="vx-panel-header"><strong>{event.type.replaceAll(".", " · ").replaceAll("_", " ")}</strong>{event.transactionStatus && <Badge tone={event.transactionStatus === "confirmed" ? "good" : event.transactionStatus === "pending" ? "warn" : "bad"}>{event.transactionStatus === "confirmed" ? "Confirmed at this point" : event.transactionStatus}</Badge>}</div>
          <p>{event.message}</p><small>{date(event.at)} · {event.actorName}{event.blockNumber ? ` · Block ${event.blockNumber}` : ""}</small>
          {event.txHash && <p className="vx-mono vx-break vx-fineprint">{event.txHash}</p>}
          {event.txHash && detail.config.explorerUrl && <External href={`${detail.config.explorerUrl}/tx/${event.txHash}`}>View transaction</External>}
        </li>)}
      </ul>
      <p className="vx-fineprint">This is the chronological audit history. Reorg withdrawals preserve earlier observations; current authoritative payment status appears in Settlement.</p>
    </> : <Empty title="No activity has been recorded yet.">Changes to this task and its confirmed transactions appear here as the work progresses.</Empty>}
  </section>;
}
