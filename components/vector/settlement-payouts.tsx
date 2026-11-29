import type { VectorBootstrap, VectorTask } from "@/lib/vector/types";
import { displayAmount, Notice } from "./ui";

export function SettlementPayouts({ task, config }: { task: VectorTask; config: VectorBootstrap["config"] }) {
  const { chain, manifest } = task;
  if (!chain || ![3, 4, 5].includes(chain.status)) return null;
  const primaryBudget = BigInt(manifest.reviewers.primary.feeAtomic);
  const backupBudget = BigInt(manifest.reviewers.backup.feeAtomic);
  const primaryPaid = chain.primaryReviewed ? primaryBudget : BigInt(0);
  const backupPaid = chain.backupReviewed ? backupBudget : BigInt(0);
  const unusedFees = primaryBudget + backupBudget - primaryPaid - backupPaid;
  const released = chain.status === 3;
  const amount = (value: string | bigint) => displayAmount(value.toString(), config.tokenDecimals, config.tokenSymbol);
  return <section className="vx-panel">
    <h2>Settlement distribution</h2>
    <p>Amounts follow the contract’s terminal state at the last confirmed checkpoint.</p>
    {task.syncError && <Notice error>Reconciliation is unavailable. This distribution reflects the last confirmed observation and may be stale. Refresh chain before relying on it.</Notice>}
    <dl className="vx-definitions">
      <div><dt>{released ? "Reward paid to agent" : "Reward refunded to sponsor"}</dt><dd>{amount(manifest.settlement.rewardAtomic)}</dd></div>
      <div><dt>Reward recipient</dt><dd className="vx-mono vx-break">{released ? manifest.agent.address : manifest.sponsor.address}</dd></div>
      <div><dt>Primary reviewer fee paid</dt><dd>{amount(primaryPaid)}</dd></div>
      <div><dt>Primary reviewer wallet</dt><dd className="vx-mono vx-break">{manifest.reviewers.primary.address}</dd></div>
      <div><dt>Backup reviewer fee paid</dt><dd>{amount(backupPaid)}</dd></div>
      <div><dt>Backup reviewer wallet</dt><dd className="vx-mono vx-break">{manifest.reviewers.backup.address}</dd></div>
      <div><dt>Unused fees refunded to sponsor</dt><dd>{amount(unusedFees)}</dd></div>
      <div><dt>Sponsor refund wallet</dt><dd className="vx-mono vx-break">{manifest.sponsor.address}</dd></div>
    </dl>
    <p className="vx-fineprint">Review fees are paid only for an authorized decision recorded on chain, and transfer when the escrow settles. The last confirmed block is an observation checkpoint, not necessarily the settlement transaction’s block.</p>
  </section>;
}
