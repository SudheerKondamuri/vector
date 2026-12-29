import { useEffect, useRef, useState, type FormEvent } from "react";
import { go, Link, useRoute } from "../router";
import { set, useStore, type Who } from "../data";
import { Brand } from "../shell";
import { Button, Say } from "../ui/kit";
import { Stream } from "../ui/stream";

type Mode = "sign-in" | "register" | "verify" | "recover" | "reset";
const HEADS: Record<Mode, [string, string?]> = {
  "sign-in": ["Welcome back."], register: ["Create your account.", "It takes a minute."], verify: ["Check your inbox.", "One link, and you are in."],
  recover: ["Forgot your password?", "We send you a link."], reset: ["Choose a new password."],
};
const VERBS: Record<Mode, [string, string]> = { "sign-in": ["Sign in", "Signing in…"], register: ["Create account", "Creating your account…"], verify: ["Open the link", "Confirming…"], recover: ["Send the link", "Sending…"], reset: ["Save the password", "Saving…"] };

function Field({ name, label, hint, error, onFocus, onBlur, ...rest }: React.InputHTMLAttributes<HTMLInputElement> & { name: string; label: string; hint?: string; error?: string }) {
  return (
    <div className="rail-field" data-error={error ? true : undefined}>
      <label htmlFor={name}>{label}</label>
      <div data-rail={name}><input id={name} name={name} aria-invalid={error ? true : undefined} aria-describedby={error || hint ? `${name}-more` : undefined} onFocus={onFocus} onBlur={onBlur} {...rest} /></div>
      {(error || hint) && <p id={`${name}-more`} className="rail-more" role={error ? "alert" : undefined}>{error ?? hint}</p>}
    </div>
  );
}

export function Entry() {
  const { parts } = useRoute(), { view } = useStore();
  const mode = (parts[1] in HEADS ? parts[1] : "sign-in") as Mode;
  const [lit, setLit] = useState<string | null>(null), [busy, setBusy] = useState(false), [errors, setErrors] = useState<Record<string, string>>({}), [sent, setSent] = useState(false);
  const form = useRef<HTMLFormElement>(null), away = view === "offline";
  useEffect(() => { setErrors({}); setSent(false); setBusy(false); setLit(null); }, [mode]);
  const focus = (name: string) => ({ onFocus: () => setLit(name), onBlur: () => setLit(from => from === name ? null : from) });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget), read = (name: string) => String(data.get(name) ?? "").trim(), found: Record<string, string> = {};
    if ((mode === "register") && read("name").length < 2) found.name = "Enter your name, so that we can address you.";
    if ((["sign-in", "register"].includes(mode) || (mode === "recover" && !sent)) && !/^\S+@\S+\.\S+$/.test(read("email"))) found.email = "Enter an email address, like you@example.com.";
    if (mode === "sign-in" && !read("password")) found.password = "Enter your password.";
    if (["register", "reset"].includes(mode) && read("password").length < 12) found.password = "Use at least 12 characters. A few words in a row are easy to remember.";
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) { form.current?.querySelector<HTMLInputElement>(`#${first}`)?.focus(); return; }
    setBusy(true); setLit("go");
    window.setTimeout(() => {
      setBusy(false);
      if (away) { setErrors({ form: "Vector cannot be reached right now. Nothing was sent, so you can simply try again." }); return; }
      if (mode === "register") go("/auth/verify", "none");
      else if (mode === "recover") { if (sent) go("/auth/reset", "none"); else setSent(true); }
      else if (mode === "reset") go("/auth/sign-in/changed", "none");
      else if (mode === "verify") { set({ who: "new", signedIn: true, view: "ready" }); go("/onboarding", "enter"); }
      else {
        const who = (["sponsor", "participant", "reviewer"] as Who[]).find(item => read("email").toLowerCase() === `${item}@example.test`);
        if (!who) { setErrors({ form: "This email and password do not match. In this prototype you can use sponsor@, participant@ or reviewer@example.test." }); return; }
        set({ who, signedIn: true }); go("/workspace", "enter");
      }
    }, 750);
  }

  const mailed = mode === "verify" || (mode === "recover" && sent), [first, then] = mode === "recover" && sent ? ["Look in your inbox.", "A link is on its way."] : HEADS[mode], [verb, doing] = mailed ? VERBS.verify : VERBS[mode];
  return (
    <main className="entry" id="main">
      <Stream lit={lit} cut={away && Boolean(errors.form)} layout={`${mode}${Object.keys(errors).join()}${sent}`} />
      <header className="entry-bar"><Brand to="/" /><p>{mode === "sign-in" ? <><span>New to Vector? </span><Link to="/auth/register" move="none">Create an account</Link></> : <><span>Have an account? </span><Link to="/auth/sign-in" move="none">Sign in</Link></>}</p></header>
      <form key={mode} ref={form} className="entry-form" data-stream-block noValidate onSubmit={submit}>
        <Say first={first} then={then} />
        {mode === "verify" ? <p className="entry-text">The link confirms that the address is yours. It works for one day. Nothing there? Look in the spam folder, or <button type="button" className="inline" onClick={() => setSent(true)}>send it again</button>.</p>
          : mailed ? <p className="entry-text" role="status">It comes only if that address has an account, and it works for one hour. Nothing there? Look in the spam folder, or <button type="button" className="inline" onClick={() => setSent(false)}>try another address</button>.</p>
          : parts[2] === "changed" ? <p className="entry-text" role="status">Your new password is saved. Sign in with it.</p> : null}
        {mode === "register" && <Field name="name" label="Your name" autoComplete="name" error={errors.name} {...focus("name")} />}
        {["sign-in", "register", "recover"].includes(mode) && !(mode === "recover" && sent) && <Field name="email" type="email" label="Email" autoComplete="email" spellCheck={false} defaultValue={mode === "sign-in" ? "sponsor@example.test" : ""} error={errors.email} {...focus("email")} />}
        {["sign-in", "register", "reset"].includes(mode) && <Field name="password" type="password" label="Password" autoComplete={mode === "sign-in" ? "current-password" : "new-password"} defaultValue={mode === "sign-in" && !parts[2] ? "only an example" : ""} hint={mode === "sign-in" ? undefined : "At least 12 characters."} error={errors.password} {...focus("password")} />}
        {errors.form && <p className="entry-alert" role="alert">{errors.form}</p>}
        <div className="entry-go">
          <Button type="submit" look="main" busy={busy} data-rail="go" data-rail-into="" {...focus("go")}>{busy ? doing : errors.form ? "Try again" : verb}</Button>
          {mode === "sign-in" && <Link to="/auth/recover" move="none">Forgot your password?</Link>}
          {mailed && <span className="stand-in">Stands in for the link in the email</span>}
          {sent && mode === "verify" && <span role="status">Sent again.</span>}
        </div>
      </form>
    </main>
  );
}
