import { useCallback, useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes } from "react";
import { isServiceUnavailableError, vectorApi, VectorApiError } from "@/lib/app-data/client";
import { nextOf, pageOf } from "@/lib/app-data/pages";
import { fingerprint } from "@/lib/app-data/seal";
import type { PilotUser } from "@/lib/app-data/types";
import { useVectorApp } from "../app-provider";
import { Brand } from "../frame";
import { knotted } from "../motion/scenes";
import { go, Link, rename, useRoute, useTitle } from "../route";
import { useBoxes, useScene } from "../ui/field";
import { Button } from "../ui/kit";

type Mode = "sign-in" | "register" | "verify" | "recover" | "reset";
const HEADS: Record<Mode, string> = { "sign-in": "Welcome back.", register: "Create your account.", verify: "Check your inbox.", recover: "Forgot your password?", reset: "Choose a new password." };
const VERBS: Record<Mode, [string, string]> = { "sign-in": ["Sign in", "Signing in…"], register: ["Create account", "Creating it…"], verify: ["I opened the link", "Looking…"], recover: ["Send the link", "Sending…"], reset: ["Save the password", "Saving…"] };
const TITLES: Record<Mode, string> = { "sign-in": "Sign in", register: "Create an account", verify: "Confirm your address", recover: "Forgot your password", reset: "Choose a new password" };
/** SHA-256 of nothing: the knot of an empty text. */
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function Field({ name, label, hint, error, ...rest }: InputHTMLAttributes<HTMLInputElement> & { name: string; label: string; hint?: string; error?: string }) {
  const id = `auth-${name}`;
  return (
    <div className="ask-field" data-error={error ? true : undefined}>
      <label htmlFor={id}>{label}</label>
      <input id={id} name={name} data-box={name} aria-invalid={error ? true : undefined} aria-describedby={error || hint ? `${id}-more` : undefined} {...rest} />
      {(error || hint) && <p id={`${id}-more`} role={error ? "alert" : undefined}>{error ?? hint}</p>}
    </div>
  );
}

/** The door. The river of the landing page is tied into a knot that comes from the typed address, and the address stands on the end of its rope. */
export default function Entry() {
  const { parts, query } = useRoute(), { user, access, unreachable, refreshSession, logout, notify } = useVectorApp(), mode = (parts[1] in HEADS ? parts[1] : "sign-in") as Mode, next = nextOf(query.get("next"));
  const [email, setEmail] = useState(""), [print, setPrint] = useState(EMPTY), [busy, setBusy] = useState(false), [errors, setErrors] = useState<Record<string, string>>({}), [said, setSaid] = useState<string | null>(null), [loose, setLoose] = useState(0), [cut, setCut] = useState(false);
  // The secret of a link leaves the address at once, because it would stay in the browser's history. The page keeps it. An invitation stays: it only works for the address that it was sent to.
  const [token, setToken] = useState<string | null>(() => query.get("token")), [invited] = useState(() => mode === "register" && Boolean(query.get("token")));
  const page = useRef<HTMLElement>(null), form = useRef<HTMLFormElement>(null), going = useRef(false), known = user?.email ?? "", mailed = mode === "verify" || (mode === "recover" && said !== null);
  const boxes = useBoxes(page, ["knot", "email"], `${mode}${mailed}${JSON.stringify(errors)}`), asks = mode === "register" && access?.signUp === "invitation" && !invited;
  useTitle(TITLES[mode]);
  useEffect(() => { setErrors({}); setSaid(null); setBusy(false); setLoose(0); setCut(false); }, [mode]);
  useEffect(() => { let on = true; const text = (email || known).trim().toLowerCase(); if (!text) setPrint(EMPTY); else void fingerprint(text).then(value => { if (on) setPrint(value); }); return () => { on = false; }; }, [email, known]);
  useEffect(() => { if (!loose) return; const back = window.setTimeout(() => setLoose(0), 420); return () => window.clearTimeout(back); }, [loose]);
  useEffect(() => { const asked = query.get("token"); if (!asked || mode === "register") return; setToken(asked); const rest = new URLSearchParams(query); rest.delete("token"); rename(`/auth/${mode}${rest.size ? `?${rest}` : ""}`); }, [query, mode]);

  /** Where somebody goes who is signed in: where they wanted to go, or into the first steps, or to their work. */
  const enter = useCallback((account: PilotUser, fresh: boolean, move: "enter" | "none" = "enter") => {
    if (going.current && move === "none") return;
    going.current = true;
    if (account.emailVerified === false) { go(`/auth/verify${next ? `?next=${encodeURIComponent(next)}` : ""}`, "none", true); going.current = false; return; }
    go(next ?? (fresh ? "/onboarding" : "/workspace"), move, true);
  }, [next]);
  const failed = useCallback((error: unknown) => {
    const away = isServiceUnavailableError(error);
    setCut(away);
    if (!(error instanceof VectorApiError)) { setErrors({ form: error instanceof Error && error.message ? error.message : "That did not work. Try again." }); return; }
    setErrors({ ...error.fields, ...(error.fields && Object.keys(error.fields).length ? {} : { form: away ? "Vector cannot be reached right now. Nothing was sent, so you can simply try again." : error.message }) });
  }, []);

  // Who is signed in already has no business at the door.
  useEffect(() => {
    if (going.current || busy) return;
    if (user && user.emailVerified !== false && (mode !== "reset" && !(mode === "verify" && token))) enter(user, mode === "verify", mode === "verify" ? "enter" : "none");
    else if (user && user.emailVerified === false && !["verify", "reset"].includes(mode)) enter(user, false, "none");
    else if (!user && mode === "verify" && !token) go("/auth/sign-in", "none", true);
  }, [user, mode, token, busy, enter]);

  // Opened from the link in the email.
  const used = useRef<string | null>(null);
  useEffect(() => {
    if (mode !== "verify" || !token || used.current === token) return;
    used.current = token; setBusy(true); setErrors({});
    vectorApi.verifyEmail(token).then(async () => { going.current = true; const account = await refreshSession(); if (account) enter(account, true); else { going.current = false; notify("Your address is confirmed. Sign in to go on."); go("/auth/sign-in", "none", true); } })
      .catch(failed).finally(() => { setToken(null); setBusy(false); });
  }, [mode, token, refreshSession, enter, failed, notify]);
  // Opened in another tab: this one goes on where the person signed up.
  useEffect(() => {
    if (mode !== "verify" || !user) return;
    const check = () => { if (document.visibilityState === "visible") void refreshSession(); };
    document.addEventListener("visibilitychange", check); return () => document.removeEventListener("visibilitychange", check);
  }, [mode, user, refreshSession]);

  const knot = boxes?.knot, rail = boxes?.email, away = cut || Boolean(unreachable);
  useScene(() => knot ? knotted({ print, box: knot, view: { width: window.innerWidth, height: window.innerHeight }, end: rail ? { x: rail.x + rail.width, y: rail.y + rail.height - 1 } : null, loose, cut: away, open: mailed && !busy }) : null,
    knot ? `${print}${JSON.stringify(boxes)}${loose}${away}${mailed && !busy}` : "", { ms: loose ? 260 : 560, speed: busy ? .5 : .055 });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget), read = (name: string) => String(data.get(name) ?? ""), found: Record<string, string> = {}, address = email.trim(), password = read("password");
    if (mode === "register" && read("name").trim().length < 2) found.name = "Enter your name, so that others know who you are.";
    if ((["sign-in", "register"].includes(mode) || (mode === "recover" && !mailed)) && !/^\S+@\S+\.\S+$/.test(address)) found.email = "Enter an email address, like you@example.com.";
    if (mode === "sign-in" && !password) found.password = "Enter your password.";
    if (["register", "reset"].includes(mode) && password.length < 12) found.password = "Use at least 12 characters. A few words in a row are easy to remember.";
    if (asks && !read("invite").trim()) found.invite = "Paste the invitation that you were sent.";
    setErrors(found); setCut(false);
    const first = Object.keys(found)[0];
    if (first) { form.current?.querySelector<HTMLInputElement>(`#auth-${first}`)?.focus(); return; }
    setBusy(true);
    try {
      if (mode === "sign-in" || mode === "register") {
        going.current = true;
        if (mode === "sign-in") await vectorApi.login({ email: address, password }); else await vectorApi.register({ name: read("name").trim(), email: address, password, invitationToken: (invited ? token : read("invite").trim()) || undefined });
        const account = await refreshSession();
        if (!account) throw new Error("You are signed in, but your account could not be loaded. Reload this page.");
        enter(account, mode === "register");
      } else if (mode === "recover") { const sent = await vectorApi.forgotPassword(address); setSaid(sent.message); }
      else if (mode === "reset") { await vectorApi.resetPassword({ token: token ?? "", password }); if (user) await logout(); setToken(null); going.current = false; go("/auth/sign-in?changed=1", "none", true); }
      else { const account = await refreshSession(); if (account?.emailVerified === false) setErrors({ form: "The address is not confirmed yet. Look for the email in your spam folder too." }); }
    } catch (error) {
      going.current = false;
      // A wrong password shakes the knot loose for a moment.
      if (mode === "sign-in" && error instanceof VectorApiError && error.status === 401) setLoose(1);
      failed(error);
    } finally { setBusy(false); }
  }
  async function again() {
    setErrors({}); setSaid(null);
    try { setSaid((await vectorApi.resendVerification()).message); } catch (error) { failed(error); }
  }

  const dead = mode === "reset" && !token, head = mode === "recover" && mailed ? "Look in your inbox." : mode === "verify" && token ? "One moment." : dead ? "This needs the link from the email." : HEADS[mode], [verb, doing] = VERBS[mode], here = next ? pageOf(next.split(/[?#]/)[0]) : null;
  const keep = next ? `?next=${encodeURIComponent(next)}` : "";
  return (
    <main ref={page} className="entry" id="main" data-mode={mode}>
      <header className="entry-bar"><Brand to="/" /><p>{user && mode === "verify" ? <button type="button" className="inline" onClick={() => void logout()}>Sign out</button> : mode === "sign-in" ? <><span>New to Vector? </span><Link to={`/auth/register${keep}`} move="none">Create an account</Link></> : <><span>Have an account? </span><Link to={`/auth/sign-in${keep}`} move="none">Sign in</Link></>}</p></header>
      <form key={mode} ref={form} className="entry-form" noValidate onSubmit={event => void submit(event)} onInput={event => { const { name } = event.target as HTMLInputElement; setErrors(now => Object.fromEntries(Object.entries(now).filter(([key]) => key !== name && (key !== "form" || cut)))); }}>
        <h1 tabIndex={-1}>{head}</h1>
        {mode === "verify" ? token ? <p className="entry-text" role="status">Your address is being confirmed.</p> : <p className="entry-text">We sent a link to <strong>{known}</strong>. It confirms that the address is yours, and it works for one hour. Nothing there? Look in the spam folder, or <button type="button" className="inline" onClick={() => void again()}>send it again</button>.</p>
          : dead ? <p className="entry-text">Open the link in the newest email that we sent you. It works for one hour and only once. You can also <Link to="/auth/recover" move="none">ask for another one</Link>.</p>
          : mailed ? <p className="entry-text" role="status">{said} The link works for one hour. Nothing there? Look in the spam folder, or <button type="button" className="inline" onClick={() => setSaid(null)}>try another address</button>.</p>
          : mode === "sign-in" && query.get("changed") ? <p className="entry-text" role="status">Your new password is saved. All sessions and all keys of agents ended. Sign in with the new password.</p>
          : mode === "recover" ? <p className="entry-text">We send you a link with which you choose a new one.</p> : mode === "reset" ? <p className="entry-text">Everybody who is signed in to your account is signed out then, and the keys of your agents end.</p>
          : invited ? <p className="entry-text">You are invited. Your invitation is filled in already.</p> : null}
        {mode === "register" && <Field name="name" label="Your name" autoComplete="name" maxLength={80} error={errors.name} />}
        {["sign-in", "register", "recover"].includes(mode) && !mailed && <Field name="email" type="email" label="Email" autoComplete="email" spellCheck={false} value={email} onChange={event => setEmail(event.target.value)} error={errors.email} />}
        {["sign-in", "register", "reset"].includes(mode) && !dead && <Field name="password" type="password" label={mode === "reset" ? "New password" : "Password"} autoComplete={mode === "sign-in" ? "current-password" : "new-password"} hint={mode === "sign-in" ? undefined : "At least 12 characters."} error={errors.password} />}
        {asks && <Field name="invite" label="Your invitation" autoComplete="off" spellCheck={false} hint="New accounts need an invitation here. The link that you were sent fills it in." error={errors.invite ?? errors.invitationToken} />}
        {errors.form && <p className="entry-alert" role="alert">{errors.form}</p>}
        {!dead && !(mode === "recover" && mailed) && <div className="entry-go">
          <Button type="submit" look="main" busy={busy}>{busy ? doing : verb}</Button>
          {mode === "sign-in" && <Link to="/auth/recover" move="none">Forgot your password?</Link>}
          {mode === "verify" && said && <span role="status">Sent again.</span>}
        </div>}
        {!user && next && access?.browsing && ["explore", "agreement", "developers"].includes(here ?? "") && <p className="entry-else"><Link to={next} move="fade">Keep reading without an account</Link></p>}
      </form>
      <div className="entry-knot"><div data-box="knot" />
        <p>{mailed ? mode === "verify" ? "The knot closes when the address is confirmed." : "The knot closes when you have a new password." : rail ? "One letter changes the whole knot. Every agreement gets its own, made from its text, so nobody can change a word unnoticed." : "Every agreement gets a knot of its own, made from its text."}</p></div>
    </main>
  );
}
