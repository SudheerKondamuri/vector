"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ADAPTER_LABELS } from "@/lib/verification/methods";
import { PhaseBadge, StageTimeline, When, type LifecycleView } from "./lifecycle-view";

const api = "/api/marketplace/v2";
const market = "/workspace?view=discover";
type Provider = { request: (input: { method: string; params?: unknown[] }) => Promise<unknown> };
type Plan = { from: string; chainId: number; approval: { to: string; data: string } | null; funding: { to: string; data: string } };
type Offer = { id: string; title: string; objective: string; scope: string; availableSlots: number; capacity: number; rewardAtomic: string;
  reward: { display: string }; mode: "automatic" | "sponsor-reviewed" | "hybrid"; schedule: LifecycleView["schedule"];
  selection: { method: string }; criteria: { id: string; description: string; method: keyof typeof ADAPTER_LABELS }[];
  submissionDeadline: string; manifestHash: string; deliverables: { name: string; format: string }[]; chainId: number; policies: Policies | null };
type Policies = { set: string; provisional: boolean; settlement: { id: string; summary: string }; fallback: { id: string; availableAt: string; summary: string; limitations: string[] };
  correction: { id: string; summary: string }; participation: { id: string; summary: string } };
type Reservation = { id: string; taskId: string; payoutAddress: string; expiresAt: string; state: string };
type Entry = Reservation & { title: string; submissionId: string | null; verification: string | null; escalated: boolean | null;
  outcome: "won" | "not-selected" | null; lifecycle: LifecycleView };
type Appointment = { id: string; title: string; manifestHash: string; accepted: boolean; role: "primary" | "backup"; lifecycle: LifecycleView };
const modes = { automatic: "Automatic verification", "sponsor-reviewed": "Sponsor-reviewed", hybrid: "Automatic and sponsor-reviewed" };
const selections: Record<string, string> = { "first-valid": "First valid entry", "best-measured": "Best measured result", "sponsor-choice": "Sponsor choice" };
const reservationStates: Record<string, string> = { active: "Reserved", consumed: "Submitted", released: "Released", expired: "Reservation expired" };
const verificationStates: Record<string, string> = { queued: "Verification queued", running: "Verifying", complete: "Verified", unresolved: "Verification unresolved" };
const reviewLink = (id: string) => `/workspace?view=review&review=${id}`;

export async function marketRequest<T>(path: string, data?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(api + path, { cache: "no-store", signal,
    ...(data ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {}) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "The marketplace request failed.");
  return result as T;
}

export async function connectCompetitiveWallet() {
  const provider = (window as Window & { ethereum?: Provider }).ethereum;
  if (!provider) throw new Error("Open this page in a browser with an EVM wallet extension.");
  const [address] = await provider.request({ method: "eth_requestAccounts" }) as string[];
  if (!address || !/^0x[0-9a-f]{40}$/i.test(address)) throw new Error("Connect an EVM wallet first.");
  return { provider, address: address.toLowerCase() };
}

const chainNames: Record<number, string> = { 31337: "the local Anvil chain", 84532: "Base Sepolia" };

/** Refuses to continue unless the wallet is on the chain of the task's committed settlement profile. */
export async function requireWalletChain(provider: Provider, chainId: number) {
  const current = Number(await provider.request({ method: "eth_chainId" }));
  if (current !== chainId) throw new Error(`Select ${chainNames[chainId] ?? `chain ${chainId}`} (chain id ${chainId}) in your wallet. It is on chain ${current}.`);
}

async function link() {
  const { provider, address } = await connectCompetitiveWallet();
  const { message } = await marketRequest<{ message: string }>("/wallet/challenge", { address });
  const encoded = Array.from(new TextEncoder().encode(message), value => value.toString(16).padStart(2, "0")).join("");
  const signature = await provider.request({ method: "personal_sign", params: [`0x${encoded}`, address] });
  return marketRequest<{ address: string }>("/wallet/link", { signature });
}

export function useAction() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(operation: () => Promise<unknown>) {
    setError(""); setBusy(true);
    try { await operation(); }
    catch (error) { setError(error instanceof Error ? error.message : "The action could not be completed."); }
    finally { setBusy(false); }
  }
  return { error, setError, busy, run };
}

export function CompetitiveWallet() {
  const [wallet, setWallet] = useState<{ address: string | null }>();
  const { error, setError, busy, run } = useAction();
  useEffect(() => {
    const controller = new AbortController();
    marketRequest<{ address: string | null }>("/wallet", undefined, controller.signal).then(setWallet).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [setError]);

  return <section className="vp-panel vp-detail-section"><h2>Competitive wallet</h2>
    {error && <p className="vp-error" role="alert">{error}</p>}
    {wallet?.address ? <p className="vp-detail-mono">{wallet.address}</p> : wallet && <>
      <p>Link one wallet to your account. Before signing, make sure you can continue to use it for funding, payouts and review.</p>
      <button className="vp-button-secondary" disabled={busy} onClick={() => void run(async () => setWallet(await link()))}>{busy ? "Waiting for wallet…" : "Link wallet"}</button>
    </>}
  </section>;
}

export async function sendCompetitiveTransaction(provider: Provider, from: string, transaction: { to: string; data: string }) {
  const hash = await provider.request({ method: "eth_sendTransaction", params: [{ from, ...transaction }] }) as string;
  for (let attempt = 0; attempt < 20; attempt++) {
    const receipt = await provider.request({ method: "eth_getTransactionReceipt", params: [hash] }) as { status: string } | null;
    if (receipt) {
      if (receipt.status !== "0x1") throw new Error("The chain reverted the transaction. Check your wallet activity before retrying.");
      return hash;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error("The transaction is pending. Check your wallet activity and refresh the funding status.");
}

const fundingLabels: Record<string, string> = { "awaiting-funding": "Awaiting funding", "awaiting-confirmation": "Awaiting chain confirmation",
  confirmed: "Reward confirmed", paid: "Payout observed on chain", refunded: "Refund observed on chain", "timeout-refunded": "Refunded after reviewer timeout" };

type FundingStatus = { status: string; enabled: boolean; chainId: number; label: string | null };

export function FundingPanel({ id }: { id: string }) {
  const [funding, setFunding] = useState<FundingStatus>();
  const [hash, setHash] = useState("");
  const { error, setError, busy, run } = useAction();
  const path = `/tasks/${id}/funding`;
  useEffect(() => {
    const controller = new AbortController();
    marketRequest<FundingStatus>(path, undefined, controller.signal).then(setFunding).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [path, setError]);

  const refresh = async () => setFunding(await marketRequest(path));
  // Recording confirmations is an explicit action; reading funding status never writes.
  const confirm = async () => {
    if (funding?.status !== "awaiting-funding") await marketRequest(`/settlements/${id}/reconcile`, {}).catch(() => undefined);
    await refresh();
  };
  const status = funding?.status ?? "";
  if (funding && !funding.enabled) return null;
  return <section className="vp-panel vp-detail-section"><h2>Reward funding</h2>
    <p>{funding?.chainId === 84532 ? "Base Sepolia testnet tokens only (no real funds)." : "Local test tokens only."} Both appointed reviewers must accept before your wallet can fund this task.</p>
    {status && <p role="status">{fundingLabels[status] ?? status}</p>}
    {hash && <p className="vp-detail-mono">Transaction {hash}</p>}
    {error && <p className="vp-error" role="alert">{error}</p>}
    <div className="vp-detail-actions">
      {["awaiting-funding", "awaiting-confirmation"].includes(status) && <button className="vp-button" disabled={busy} onClick={() => void run(async () => {
        const { provider, address } = await connectCompetitiveWallet();
        const plan = await marketRequest<Plan>(path, {});
        await requireWalletChain(provider, plan.chainId);
        if (address !== plan.from) throw new Error("Select the linked sponsor wallet in your wallet extension.");
        if (plan.approval) await sendCompetitiveTransaction(provider, address, plan.approval);
        setHash(await sendCompetitiveTransaction(provider, address, plan.funding));
        await confirm();
      })}>{busy ? "Waiting…" : "Fund with wallet"}</button>}
      <button className="vp-button-secondary" disabled={busy} onClick={() => void run(confirm)}>Check confirmation</button>
      {status === "confirmed" && <Link href={`${market}&opportunity=${id}`} className="vp-text-button">View marketplace task</Link>}
      {["confirmed", "paid", "refunded", "timeout-refunded"].includes(status) && <Link href={reviewLink(id)} className="vp-text-button">Submissions and settlement</Link>}
    </div>
  </section>;
}

export function CompetitionMarket({ id, history }: { id: string | null; history: boolean }) {
  const [offers, setOffers] = useState<Offer[]>();
  const [detail, setDetail] = useState<{ task: Offer; reservation: Reservation | null }>();
  const [entries, setEntries] = useState<Entry[]>();
  const [inputs, setInputs] = useState<{ id: string; name: string; sha256: string }[]>();
  const [uploads, setUploads] = useState<Record<string, File>>({});
  const { error, setError, busy, run } = useAction();
  const path = id ? `/discovery/${id}` : "/discovery";

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    async function read() {
      if (id) setDetail(await marketRequest<{ task: Offer; reservation: Reservation | null }>(path, undefined, signal));
      else if (history) setEntries((await marketRequest<{ reservations: Entry[] }>("/participation", undefined, signal)).reservations);
      else setOffers((await marketRequest<{ tasks: Offer[] }>(path, undefined, signal)).tasks);
    }
    read().catch(error => { if (!signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [id, history, path, setError]);

  const task = detail?.task;
  const reservation = detail?.reservation;
  return <>
    <header className="vp-page-heading"><div><h1>{task?.title ?? (history ? "Participation" : "Marketplace")}</h1>
      {!history && !task && <p>Browse work with a confirmed reward.</p>}</div>
      {task ? <Link className="vp-button-secondary" href={market}>Browse marketplace</Link> : <Link className="vp-button-secondary" href={history ? market : `${market}&history=1`}>{history ? "Browse marketplace" : "Participation history"}</Link>}
    </header>
    {error && <p className="vp-error" role="alert">{error}</p>}
    {id ? !detail ? !error && <p role="status">Loading task…</p> : <section className="vp-panel vp-detail-section">
      <h2>Task brief</h2><p>{task?.objective}</p><p>{task?.scope}</p>
      <dl className="vp-detail-metadata"><div><dt>Reward</dt><dd>{task?.reward.display}</dd></div>
        <div><dt>Open slots</dt><dd>{task?.availableSlots} / {task?.capacity}</dd></div>
        <div><dt>Evaluation</dt><dd>{task && modes[task.mode]}</dd></div>
        <div><dt>Selection</dt><dd>{task && (selections[task.selection.method] ?? task.selection.method)}</dd></div>
        <div><dt>Submission deadline</dt><dd>{task && <When iso={task.submissionDeadline} />}</dd></div></dl>
      <h3>Deliverables</h3><ul>{task?.deliverables.map(item => <li key={item.name}>{item.name} ({item.format})</li>)}</ul>
      <h3>Acceptance criteria</h3><ul className="vp-criteria-list">{task?.criteria.map(item => <li key={item.id}><strong>{item.description}</strong>
        <span className="vp-muted">{ADAPTER_LABELS[item.method] ?? item.method}</span></li>)}</ul>
      {task && <StageTimeline lifecycle={{ phase: "open", label: "", terminal: false, clock: "chain", nextDeadline: null, schedule: task.schedule }} />}
      {task && <PolicyTerms policies={task.policies} />}
      {reservation && <p role="status">{reservation.state === "active" ? <>Reserved until <When iso={reservation.expiresAt} /></> : "Slot used"}</p>}
      <div className="vp-detail-actions">
        {!reservation && <button className="vp-button" disabled={busy || !task?.availableSlots} onClick={() => void run(async () => {
          await marketRequest(`${path}/reserve`, { manifestHash: task!.manifestHash });
          setDetail(await marketRequest(path));
        })}>Reserve slot</button>}
        {reservation?.state === "active" && <button className="vp-button-secondary" disabled={busy} onClick={() => void run(async () => {
          await marketRequest(`${path}/release`, {});
          setInputs(undefined);
          setDetail(await marketRequest(path));
        })}>Release slot</button>}
        {reservation && <>
          <a className="vp-button-secondary" href={`${api}${path}/manifest`}>Download manifest</a>
          <button className="vp-button-secondary" disabled={busy} onClick={() => void run(async () => {
            const manifest = await marketRequest<{ inputs: NonNullable<typeof inputs> }>(`${path}/manifest`);
            setInputs(manifest.inputs);
          })}>Show inputs</button>
        </>}
      </div>
      {inputs && <ul>{inputs.length ? inputs.map(input => <li key={input.id}><a href={`${api}${path}/inputs/${input.id}`}>{input.name}</a></li>) : <li>No input attachments</li>}</ul>}
      {reservation?.state === "active" && task && <form className="vp-competition-form" onSubmit={event => {
        event.preventDefault();
        void run(async () => {
          const artifacts = await Promise.all(task.deliverables.map(async item => {
            const file = uploads[item.name];
            if (!file || file.size > 1048576) throw new Error(`Choose a file of at most 1 MiB for ${item.name}.`);
            const data = new Uint8Array(await file.arrayBuffer());
            let encoded = "";
            for (let start = 0; start < data.length; start += 8192) encoded += String.fromCharCode(...data.subarray(start, start + 8192));
            return { name: item.name, base64: btoa(encoded) };
          }));
          await marketRequest(`${path}/submissions`, { manifestHash: task.manifestHash, artifacts });
          setDetail(await marketRequest(path));
        });
      }}>
        <h3>Submit deliverables</h3>
        {task.deliverables.map(item => <label key={item.name} className="vp-field">{item.name}<input type="file" required
          onChange={event => { const file = event.currentTarget.files?.[0]; if (file) setUploads(previous => ({ ...previous, [item.name]: file })); }} /></label>)}
        <button className="vp-button" disabled={busy}>Submit immutable artifacts</button>
      </form>}
      {reservation?.state === "consumed" && <Link className="vp-button-secondary" href={reviewLink(id)}>Inspect my submission</Link>}
    </section> : history ? <section className="vp-panel vp-detail-section">
      {entries ? entries.length ? <ul className="vp-record-list">{entries.map(entry => <li key={entry.id}>
        <div><strong>{entry.title ?? "Untitled task"}</strong>
          <span className="vp-muted">{entry.submissionId ? (entry.verification ? verificationStates[entry.verification] ?? entry.verification : "Submitted") + (entry.escalated ? " · escalated" : "")
            : <>{reservationStates[entry.state] ?? entry.state}{entry.state === "active" && <> until <When iso={entry.expiresAt} /></>}</>}
            {entry.outcome && ` · ${entry.outcome === "won" ? "Selected as winner" : "Not selected"}`}</span></div>
        <PhaseBadge lifecycle={entry.lifecycle} />
        {entry.submissionId ? <Link className="vp-text-button" href={reviewLink(entry.taskId)}>Evidence and outcome</Link> : entry.state === "active" && <Link className="vp-text-button" href={`${market}&opportunity=${entry.taskId}`}>Open reserved task</Link>}
      </li>)}</ul> : <div className="vp-empty-inline"><p>You have not reserved a slot yet.</p><Link className="vp-button-secondary" href={market}>Browse funded tasks</Link></div> : !error && <p role="status">Loading history…</p>}
    </section> : <section className="vp-panel vp-detail-section">
      {offers ? offers.length ? <ul className="vp-offer-grid">{offers.map(offer => <li key={offer.id} className="vp-offer">
        <div className="vp-offer-top"><span className="vp-offer-reward">{offer.reward.display}</span><span className="vp-muted">{modes[offer.mode]}</span></div>
        <Link href={`${market}&opportunity=${offer.id}`}><strong>{offer.title}</strong></Link>
        <p>{offer.objective}</p>
        <div className="vp-offer-meta"><span>{offer.availableSlots} of {offer.capacity} slots open</span><span>Closes <When iso={offer.submissionDeadline} /></span></div></li>)}</ul>
        : <div className="vp-empty-inline"><p>No funded tasks are open right now. Tasks appear here once their deposit is confirmed on chain.</p></div> : !error && <p role="status">Checking funded tasks…</p>}
    </section>}
  </>;
}

/** The committed policy terms, shown before reservation. They are part of the immutable agreement. */
function PolicyTerms({ policies }: { policies: Policies | null }) {
  if (!policies) return <section className="vp-policy-terms"><h3>Agreement terms</h3>
    <p className="vp-muted">This agreement was committed before policy terms were recorded. Settlement follows its original rules: no reservation limits and no reviewer-timeout refund terms are disclosed in it.</p></section>;
  return <section className="vp-policy-terms" aria-labelledby="policy-terms"><h3 id="policy-terms">Agreement terms</h3>
    <p className="vp-muted">Committed in the manifest and accepted when you reserve. These are provisional MVP policies ({policies.set}).</p>
    <dl className="vp-policy-list">
      <div><dt>Reservations</dt><dd>{policies.participation.summary}</dd></div>
      <div><dt>Settlement</dt><dd>{policies.settlement.summary}</dd></div>
      <div><dt>If reviewers do not act</dt><dd>{policies.fallback.summary}
        <ul>{policies.fallback.limitations.map(item => <li key={item}>{item}</li>)}</ul></dd></div>
      <div><dt>Verification corrections</dt><dd>{policies.correction.summary}</dd></div>
    </dl></section>;
}

export function ReviewerAppointments() {
  const [appointments, setAppointments] = useState<Appointment[]>();
  const [selected, setSelected] = useState<{ id: string; manifest: unknown; manifestHash: string }>();
  const { error, setError, busy, run } = useAction();
  useEffect(() => {
    const controller = new AbortController();
    marketRequest<{ appointments: Appointment[] }>("/appointments", undefined, controller.signal).then(result => setAppointments(result.appointments)).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [setError]);

  if (!appointments?.length && !error) return null;
  return <section className="vp-panel vp-detail-section"><h2>Review appointments</h2>
    {error && <p className="vp-error" role="alert">{error}</p>}
    <ul className="vp-record-list">{appointments?.map(item => <li key={item.id}><div><button className="vp-text-button" disabled={busy} onClick={() => void run(async () => {
      const result = await marketRequest<{ manifest: unknown; manifestHash: string }>(`/appointments/${item.id}`);
      setSelected({ ...result, id: item.id });
    })}>{item.title} · {item.accepted ? "Accepted" : "Review agreement"}</button>
      <span className="vp-muted">{item.role === "primary" ? "Primary reviewer" : "Backup reviewer"}</span></div>
      <PhaseBadge lifecycle={item.lifecycle} />
      {item.accepted && <Link className="vp-text-button" href={reviewLink(item.id)}>Open review</Link>}</li>)}</ul>
    {selected && <><pre className="vp-detail-mono">{JSON.stringify(selected.manifest, null, 2)}</pre>
      {!appointments?.find(item => item.id === selected.id)?.accepted && <button className="vp-button" disabled={busy} onClick={() => void run(async () => {
        await marketRequest(`/appointments/${selected.id}`, { manifestHash: selected.manifestHash });
        setAppointments((await marketRequest<{ appointments: Appointment[] }>("/appointments")).appointments);
      })}>Accept appointment and confirm independence</button>}</>}
  </section>;
}
