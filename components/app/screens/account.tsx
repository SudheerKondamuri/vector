import { useEffect, useState, type ReactNode } from "react";
import { givenOf, rolesOf } from "@/lib/app-data/account";
import { vectorApi } from "@/lib/app-data/client";
import { recordText, sponsorText } from "@/lib/app-data/judge";
import { latest, usedWhen } from "@/lib/app-data/keys";
import { count } from "@/lib/app-data/words";
import { useVectorApp } from "../app-provider";
import { useLists } from "../lists";
import { go, Link, useTitle } from "../route";
import { useKeys } from "../ui/agent";
import { Button } from "../ui/kit";
import { Failed } from "../ui/sheet";
import { Network, Wallet } from "./account/wallet";

export const Part = ({ title, id, children }: { title: string; id?: string; children: ReactNode }) => <section className="part" id={id}><h2>{title}</h2><div>{children}</div></section>;

/** One thing that the server does for the account, with its waiting and its refusal in the same place. */
function useDo() {
  const [busy, setBusy] = useState<string | null>(null), [error, setError] = useState<string | null>(null);
  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(what); setError(null);
    try { await work(); } catch (failure) { setError(failure instanceof Error ? failure.message : "That did not work. Please try again."); } finally { setBusy(null); }
  };
  return { busy, error, run };
}

/** The account: where money goes, how somebody gets in, and who they are for others. */
export default function Account() {
  const { user, wallet, logout, logoutAll } = useVectorApp(), { data, error, again } = useLists(), keys = useKeys({ wanted: Boolean(user) }), link = useDo(), leave = useDo(), [sent, setSent] = useState(false);
  useTitle("Account");
  useEffect(() => {
    if (window.location.hash === "#wallet") document.getElementById("wallet")?.scrollIntoView({ behavior: "instant" });
  }, []);
  if (!user) return null;
  const roles = data ? rolesOf(data) : [], working = keys.active, last = working?.length ? latest(working) : null, used = last && usedWhen(last, keys.now);
  return (
    <main id="main" className="account">
      <div className="account-main">
        <h1 tabIndex={-1}>{user.name}</h1><p className="account-mail">{user.email}</p>
        {user.isAdmin && <Part title="Administration"><p>You look after this Vector: whether every part of it works, who may review, and who is invited.</p><div className="choices"><Button onClick={() => go("/settings/administration")}>Open the administration</Button></div></Part>}
        <Part title="Wallet" id="wallet"><Wallet roles={roles} /></Part>
        {wallet?.address && wallet.network && <Part title="Network"><Network network={wallet.network} /></Part>}
        <Part title="Agents">{working ? <p>{working.length ? `${count(working.length, "key works", "keys work")} for this account${used ? `. The last use was ${used}` : ""}.` : "No agent has a key for this account."} An agent with a key can take places and deliver. It cannot change this page.</p> : keys.error ? <Failed error={keys.error} again={keys.again} /> : <i className="bone" style={{ height: 40 }} />}
          <div className="choices"><Button onClick={() => go("/developers#keys")}>{working?.length ? "See the keys" : "Give your agent a key"}</Button></div></Part>
        <Part title="Reviewing"><p>{user.reviews ? "You may review. Sponsors can ask you, and you say yes or no each time." : user.isAdmin ? "Administrators cannot review, because they say who may." : "To review agreements, ask an administrator to approve your account. Give them the email address above. Agents cannot review."}</p></Part>
        <Part title="Password">{sent ? <p role="status"><strong>The link is on its way to {user.email}.</strong> It works once, for one hour.</p> : <p>Vector sends a link to {user.email}. It works once, for one hour. A new password signs you out everywhere, ends every key of your agents, and stops a wallet change that still waits.</p>}
          <div className="choices"><Button busy={link.busy !== null} onClick={() => void link.run("link", async () => { await vectorApi.forgotPassword(user.email); setSent(true); })}>{link.busy ? "Sending it" : sent ? "Send it again" : "Send me the link"}</Button></div>{link.error && <p className="problem" role="alert">{link.error}</p>}</Part>
        <Part title="Signed in"><p>You are signed in here for up to seven days. If you lost a device, sign out everywhere. Keys of agents go on working.</p>
          <div className="choices"><Button busy={leave.busy === "here"} disabled={leave.busy !== null} onClick={() => void leave.run("here", logout)}>Sign out</Button><Button busy={leave.busy === "all"} disabled={leave.busy !== null} onClick={() => void leave.run("all", logoutAll)}>Sign out everywhere</Button></div>{leave.error && <p className="problem" role="alert">{leave.error}</p>}</Part>
      </div>
      <aside className="account-side" aria-label="What others see">
        <h2>What others see of you</h2>
        {!data ? error ? <Failed error={error} again={again} /> : <i className="bone" style={{ height: 130, borderRadius: 3 }} /> : <>
          {roles.includes("sponsor") && <><div className="sheet"><h3>This sponsor</h3><p>{sponsorText(givenOf(data.tasks), "agreement")}</p></div><p>Everybody who reads your terms sees this. Your name is not there: only reviewers whom you ask see it.</p></>}
          {(roles.includes("participant") || (!roles.length && !user.reviews)) && <><div className="sheet"><h3>{user.name}</h3><p>{recordText(data.record)}</p></div><p>A sponsor sees this next to an offer that you send. For everybody else you are “Participant 1”.</p></>}
          {(roles.includes("reviewer") || user.reviews) && <><div className="sheet"><h3>{user.name}</h3><p>{wallet?.address ? "Can say yes to a review now." : "Has no wallet yet, and can only say yes after linking one."}</p></div><p>Whoever writes an agreement finds your name among the reviewers. Participants see that somebody reviews, but not your name.</p></>}
          <p>Your email stays off the marketplace. Administrators can see it when managing reviewer access.</p>
        </>}
        <p><Link className="inline" to="/onboarding" move="enter">Look at the first steps again</Link></p>
      </aside>
    </main>
  );
}
