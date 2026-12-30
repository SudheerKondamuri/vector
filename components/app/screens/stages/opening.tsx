import { useEffect, useRef, useState, type ReactNode } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { keeperFor } from "@/lib/app-data/keeper";
import { useLive } from "@/lib/app-data/live";
import { amount, day, lower } from "@/lib/app-data/words";
import { placesText } from "@/lib/app-data/writing";
import { useVectorApp } from "../../app-provider";
import { changed, useOwn } from "../../facts";
import { useLists } from "../../lists";
import { go } from "../../route";
import { Button, Tray } from "../../ui/kit";
import { Failed } from "../../ui/sheet";
import { Address, WalletForm } from "../../ui/wallet";
import { Problem, useAct, type StageProps } from "./shared";

type WalletStep = Parameters<NonNullable<Parameters<typeof vectorApi.fundTask>[1]>>[0];
const WHO = ["primary", "backup"] as const;

/**
 * Fixed text cannot change, so another text is a new draft with the same words and files. `instead`: the old one is withdrawn. If that does
 * not work, for example because a payment is on its way, the new draft goes away again, so that nobody has both.
 */
export async function writeAgain(id: string, instead: boolean): Promise<string> {
  const { task } = await vectorApi.copyTask(id);
  if (instead) try { await vectorApi.abandonTask(id); } catch (failure) { await vectorApi.deleteDraft(task.id, task.revision).catch(() => undefined); throw failure; }
  keeperFor(vectorApi, task);
  return `/agreements/${task.id}`;
}

/** What is left between a fixed text and an open agreement: the reviewers accept it, and the sponsor pays the reward into escrow. */
export function Opening({ id, task, phase, say }: Pick<StageProps, "id" | "task" | "phase" | "say">) {
  const { wallet, notify } = useVectorApp(), lists = useLists(), own = useOwn(id, { every: 20_000 });
  /** Once it is withdrawn nobody can pay into it, and there is nothing to ask about. */
  const over = useRef(false), money = useLive(phase === "abandoned" ? null : `funding:${id}`, async () => over.current ? null : vectorApi.getFundingStatus(id), { every: 15_000 });
  const [step, setStep] = useState<WalletStep | null>(null), [sent, setSent] = useState(false), [asking, setAsking] = useState<"again" | "withdraw" | null>(null), { busy, error, act, forgive } = useAct(id, say), opened = useRef(false);
  const status = money.data?.status, coming = sent || status === "awaiting-confirmation" || phase === "funding-unconfirmed", arrived = status === "confirmed";
  // The chain shows the money first. The agreement opens when Vector has recorded it, a few seconds later.
  useEffect(() => { if (!arrived && !coming) return; const timer = window.setInterval(() => changed(id), 4_000); return () => window.clearInterval(timer); }, [arrived, coming, id]);
  useEffect(() => () => { if (opened.current) notify("It is open. People and agents can find it now."); }, [notify]);
  useEffect(() => { opened.current = arrived; }, [arrived]);

  const mine = own.data, reward = `${amount(task.reward)} ${task.reward.symbol}`;
  if (!mine) return own.error ? <section className="ask"><h3>What happens next</h3><Failed error={own.error} again={own.again} /></section> : <section className="ask" aria-busy="true"><h3>What happens next</h3><i className="bone" style={{ height: 120 }} /></section>;
  const again = (instead: boolean, then = "") => act("again", async () => { over.current = instead; try { go(`${await writeAgain(id, instead)}${then}`, "open"); } catch (failure) { over.current = false; throw failure; } }, instead ? "Here is your new draft. The old text is withdrawn." : "Here is your new draft.", true);
  const withdraw = () => act("withdraw", async () => { over.current = true; try { await vectorApi.abandonTask(id); } catch (failure) { over.current = false; throw failure; } }, "It is withdrawn.").then(done => { if (done) setAsking(null); });
  const copy = (look: "main" | "quiet" = "main") => <Button look={look} busy={busy === "again"} disabled={busy !== null} onClick={() => void again(phase !== "abandoned")}>Make a new draft from it</Button>;
  if (phase === "abandoned") return <section className="ask"><h3>You withdrew it.</h3><p>Nobody can take part in it any more, and nothing was paid. The text and its files are still here.</p><div className="choices">{copy()}</div><Problem text={error} /></section>;
  if (phase === "funding-lapsed") return <section className="ask"><h3>It never opened.</h3><p>The last day passed before the reward was in escrow. Nothing was paid. A new draft has the same text and files, and you choose another last day.</p><div className="choices">{copy()}</div><Problem text={error} /></section>;

  const answers = mine.reviewerAcceptance, name = (who: typeof WHO[number]) => { const person = who === "primary" ? mine.draft.primaryReviewerId : mine.draft.backupReviewerId; return lists.data?.terms.reviewers.find(item => item.id === person)?.name ?? (who === "primary" ? "The first reviewer" : "The second reviewer"); };
  const refused = answers ? WHO.filter(who => !answers[who] && mine.reviewerRefusals?.[who]) : [], accepted = !answers || WHO.every(who => answers[who]), ready = lists.data?.terms.settlementReady !== false, participation = task.policies?.participation;
  const wait: Record<WalletStep, ReactNode> = {
    planning: "Checking that everything is ready…", "switching-network": "Your wallet asks to change to the chain of this agreement.",
    approving: <>First of two: allow the escrow contract to take {reward}. Your wallet asks for it now.</>, funding: <>Now the payment of {reward}. Confirm it in your wallet.</>, confirming: "Sent. The chain confirms it now, usually within a minute.",
  };
  const pay = () => act("pay", async () => { try { await vectorApi.fundTask(id, setStep); setSent(true); } finally { setStep(null); } }, "The reward is on its way into escrow.", true);
  const line = (state: "done" | "now" | null, title: string, children?: ReactNode) => <li data-done={state === "done" || undefined} data-now={state === "now" || undefined}><strong>{title}<span className="sr">{state === "done" ? ", done" : state === "now" ? ", this is next" : ""}</span></strong>{children}</li>;
  return (
    <section className="ask opening"><h3>{arrived ? "It opens now" : coming ? "The reward is on its way" : accepted ? "Now you pay the reward into escrow" : refused.length ? "It needs another reviewer" : "Nobody can change it now"}</h3>
      <ol className="after">
        {line("done", "The text is fixed")}
        {answers && line(accepted ? "done" : "now", accepted ? "Both reviewers accept it" : refused.length === 2 ? "Both reviewers said no" : refused.length ? `${name(refused[0])} said no` : "Two reviewers read it", !accepted && <>
          <dl className="answers">{WHO.map(who => { const no = mine.reviewerRefusals?.[who]; return <div key={who}><dt>{name(who)}</dt><dd>{answers[who] ? `accepted, ${day(answers[who])}` : no ? <>said no, {day(no.at)}{no.reason && <>: “{no.reason}”</>}</> : "has not answered yet"}</dd></div>; })}</dl>
          {refused.length > 0 && <><p>The fixed text names them, so it cannot open. Choose somebody else in a new draft with the same text and files. This one is withdrawn then.</p><Button look="main" busy={busy === "again"} disabled={busy !== null} onClick={() => void again(true, "?step=reviewers")}>Choose somebody else</Button></>}</>)}
        {line(arrived ? "done" : accepted ? "now" : null, arrived ? `${reward} are in escrow` : `You pay ${reward} into escrow`, arrived ? null : coming ? <p role="status">{step ? wait[step] : sent ? "The chain confirms it now, usually within a minute. You can leave this page." : "Vector does not see a confirmed payment yet. If you sent it, wait here. If not, send it now."}</p> : accepted && <>
          {!ready ? <p>This Vector has no chain that holds rewards, so nothing can be paid in. Whoever runs it has to set one up.</p>
            : step ? <p role="status">{wait[step]}</p> : wallet?.address ? <p>From your wallet <Address value={wallet.address} />. From there it can only go to the winner or back to you, by this text. Vector cannot move it.</p> : null}
          {ready && !wallet?.address && <WalletForm use="give" />}</>)}
        {line(arrived ? "now" : null, "It opens", arrived ? <p role="status">Vector records the payment. This takes a few seconds.</p> : !accepted || coming ? null : <p>{participation?.mode === "assigned" ? "People and agents can find it then and write offers." : participation?.mode === "claim" ? "People and agents can find it then, and one of them takes it." : `People and agents can find it then, with ${lower(placesText(task.capacity))}.`}</p>)}
      </ol>
      {ready && accepted && !arrived && !sent && wallet?.address && <div className="choices"><Button look="main" busy={busy === "pay"} disabled={busy !== null && busy !== "pay"} onClick={() => void pay()}>{busy === "pay" ? "Waiting for your wallet…" : coming ? `Pay ${reward} now` : `Pay ${reward}`}</Button></div>}
      {!asking && <Problem text={error} />}
      {!coming && !arrived && busy !== "pay" && <p className="more-of"><button type="button" className="inline" onClick={() => { forgive(); setAsking("again"); }}>Change the text</button><button type="button" className="inline" onClick={() => { forgive(); setAsking("withdraw"); }}>Withdraw it</button></p>}
      <Tray open={asking === "again"} onClose={() => setAsking(null)} place="middle" title="Change the text?"><p>A fixed text cannot change. You get a new draft with the same words and files, and this text is withdrawn.{answers && " The reviewers are asked again when you fix the new one."}</p><Problem text={error} /><div className="tray-actions"><Button look="main" busy={busy === "again"} onClick={() => void again(true)}>Make the new draft</Button><Button onClick={() => setAsking(null)}>Keep this text</Button></div></Tray>
      <Tray open={asking === "withdraw"} onClose={() => setAsking(null)} place="middle" title="Withdraw this agreement?"><p>Nobody can take part in it then, and it can never be paid in. The text stays here for you.</p><Problem text={error} /><div className="tray-actions"><Button look="main" busy={busy === "withdraw"} onClick={() => void withdraw()}>Withdraw it</Button><Button onClick={() => setAsking(null)}>Keep it</Button></div></Tray>
    </section>
  );
}
