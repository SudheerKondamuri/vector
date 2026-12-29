import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes } from "react";
import { set, useStore, type Who } from "../data";
import { knotted } from "../lib/scenes";
import { fingerprint } from "../lib/seal";
import { go, Link, useRoute } from "../router";
import { Brand } from "../shell";
import { useBoxes, useScene } from "../ui/field";
import { Button } from "../ui/kit";

type Mode = "sign-in" | "register" | "verify" | "recover" | "reset";
const HEADS: Record<Mode, string> = { "sign-in": "Welcome back.", register: "Create your account.", verify: "Check your inbox.", recover: "Forgot your password?", reset: "Choose a new password." };
const VERBS: Record<Mode, [string, string]> = { "sign-in": ["Sign in", "Signing in…"], register: ["Create account", "Creating it…"], verify: ["Open the link", "Confirming…"], recover: ["Send the link", "Sending…"], reset: ["Save the password", "Saving…"] };
/** SHA-256 of nothing: the knot of an empty text. */
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function Field({ name, label, hint, error, ...rest }: InputHTMLAttributes<HTMLInputElement> & { name: string; label: string; hint?: string; error?: string }) {
  return (
    <div className="ask-field" data-error={error ? true : undefined}>
      <label htmlFor={name}>{label}</label>
      <input id={name} name={name} data-box={name} aria-invalid={error ? true : undefined} aria-describedby={error || hint ? `${name}-more` : undefined} {...rest} />
      {(error || hint) && <p id={`${name}-more`} role={error ? "alert" : undefined}>{error ?? hint}</p>}
    </div>
  );
}

/** The door. The river of the landing page is tied into a knot that comes from the typed address, and the address stands on the end of its rope. */
export function Entry() {
  const { parts } = useRoute(), { view } = useStore(), mode = (parts[1] in HEADS ? parts[1] : "sign-in") as Mode;
  const [email, setEmail] = useState(mode === "sign-in" ? "sponsor@example.test" : ""), [print, setPrint] = useState(EMPTY), [busy, setBusy] = useState(false), [errors, setErrors] = useState<Record<string, string>>({}), [sent, setSent] = useState(false), [loose, setLoose] = useState(0);
  const page = useRef<HTMLElement>(null), form = useRef<HTMLFormElement>(null), away = view === "offline", mailed = mode === "verify" || (mode === "recover" && sent), cut = away && Boolean(errors.form);
  const boxes = useBoxes(page, ["knot", "email"], `${mode}${sent}${JSON.stringify(errors)}`);
  useEffect(() => { setErrors({}); setSent(false); setBusy(false); setLoose(0); if (mode === "sign-in") setEmail(now => now || "sponsor@example.test"); }, [mode]);
  useEffect(() => { let on = true; const text = email.trim().toLowerCase(); if (!text) setPrint(EMPTY); else void fingerprint(text).then(value => { if (on) setPrint(value); }); return () => { on = false; }; }, [email]);
  useEffect(() => { if (!loose) return; const back = window.setTimeout(() => setLoose(0), 420); return () => window.clearTimeout(back); }, [loose]);
  const knot = boxes?.knot, rail = boxes?.email;
  useScene(() => knot ? knotted({ print, box: knot, view: { width: window.innerWidth, height: window.innerHeight }, end: rail ? { x: rail.x + rail.width, y: rail.y + rail.height - 1 } : null, loose, cut, open: mailed && !busy }) : null,
    knot ? `${print}${JSON.stringify(boxes)}${loose}${cut}${mailed && !busy}` : "", { ms: loose ? 260 : 560, speed: busy ? .5 : .055 });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget), read = (name: string) => String(data.get(name) ?? "").trim(), found: Record<string, string> = {};
    if (mode === "register" && read("name").length < 2) found.name = "Enter your name, so that we can address you.";
    if ((["sign-in", "register"].includes(mode) || (mode === "recover" && !sent)) && !/^\S+@\S+\.\S+$/.test(email.trim())) found.email = "Enter an email address, like you@example.com.";
    if (mode === "sign-in" && !read("password")) found.password = "Enter your password.";
    if (["register", "reset"].includes(mode) && read("password").length < 12) found.password = "Use at least 12 characters. A few words in a row are easy to remember.";
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) { form.current?.querySelector<HTMLInputElement>(`#${first}`)?.focus(); return; }
    setBusy(true);
    window.setTimeout(() => {
      setBusy(false);
      if (away) { setErrors({ form: "Vector cannot be reached right now. Nothing was sent, so you can simply try again." }); return; }
      if (mode === "register") go("/auth/verify", "none");
      else if (mode === "recover") { if (sent) go("/auth/reset", "none"); else setSent(true); }
      else if (mode === "reset") go("/auth/sign-in/changed", "none");
      else if (mode === "verify") { set({ who: "new", signedIn: true, view: "ready" }); go("/onboarding", "enter"); }
      else {
        const who = (["sponsor", "participant", "reviewer"] as Who[]).find(item => email.trim().toLowerCase() === `${item}@example.test`);
        if (!who) { setLoose(1); setErrors({ form: "This email and password do not match. In this prototype you can use sponsor@, participant@ or reviewer@example.test." }); return; }
        set({ who, signedIn: true }); go("/workspace", "enter");
      }
    }, 850);
  }

  const head = mode === "recover" && sent ? "Look in your inbox." : HEADS[mode], [verb, doing] = mailed ? VERBS.verify : VERBS[mode];
  return (
    <main ref={page} className="entry" id="main" data-mode={mode}>
      <header className="entry-bar"><Brand to="/" /><p>{mode === "sign-in" ? <><span>New to Vector? </span><Link to="/auth/register" move="none">Create an account</Link></> : <><span>Have an account? </span><Link to="/auth/sign-in" move="none">Sign in</Link></>}</p></header>
      <form key={mode} ref={form} className="entry-form" noValidate onSubmit={submit} onInput={event => { const { name } = event.target as HTMLInputElement; setErrors(now => Object.fromEntries(Object.entries(now).filter(([key]) => key !== name && (key !== "form" || away)))); }}>
        <h1 tabIndex={-1}>{head}</h1>
        {mode === "verify" ? <p className="entry-text">The link confirms that the address is yours. It works for one day. Nothing there? Look in the spam folder, or <button type="button" className="inline" onClick={() => setSent(true)}>send it again</button>.</p>
          : mailed ? <p className="entry-text" role="status">A link comes if that address has an account. It works for one hour. Nothing there? Look in the spam folder, or <button type="button" className="inline" onClick={() => setSent(false)}>try another address</button>.</p>
          : parts[2] === "changed" ? <p className="entry-text" role="status">Your new password is saved. Sign in with it.</p> : mode === "recover" ? <p className="entry-text">We send you a link with which you choose a new one.</p> : null}
        {mode === "register" && <Field name="name" label="Your name" autoComplete="name" error={errors.name} />}
        {["sign-in", "register", "recover"].includes(mode) && !(mode === "recover" && sent) && <Field name="email" type="email" label="Email" autoComplete="email" spellCheck={false} value={email} onChange={event => setEmail(event.target.value)} error={errors.email} />}
        {["sign-in", "register", "reset"].includes(mode) && <Field name="password" type="password" label="Password" autoComplete={mode === "sign-in" ? "current-password" : "new-password"} defaultValue={mode === "sign-in" && !parts[2] ? "only an example" : ""} hint={mode === "sign-in" ? undefined : "At least 12 characters."} error={errors.password} />}
        {errors.form && <p className="entry-alert" role="alert">{errors.form}</p>}
        <div className="entry-go">
          <Button type="submit" look="main" busy={busy}>{busy ? doing : errors.form ? "Try again" : verb}</Button>
          {mode === "sign-in" && <Link to="/auth/recover" move="none">Forgot your password?</Link>}
          {mailed && <span className="stand-in">Stands in for the link in the email</span>}
          {sent && mode === "verify" && <span role="status">Sent again.</span>}
        </div>
      </form>
      <div className="entry-knot"><div data-box="knot" />
        <p>{mailed ? "The knot closes when the address is confirmed." : rail ? "One letter changes the whole knot. Every agreement gets its own, made from its text, so nobody can change a word unnoticed." : "Every agreement gets a knot of its own, made from its text."}</p></div>
    </main>
  );
}
