import { lazy, StrictMode, Suspense, useEffect, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/sheet.css";
import "./styles/board.css";
import "./styles/workspace.css";
import "./styles/agreement.css";
import "./styles/stages.css";
import "./styles/pages.css";
import "./styles/entry.css";
import "./styles/developers.css";
import "./styles/writing.css";
import { load, useStore } from "./data";
import { go, useRoute } from "./router";
import { Account } from "./screens/account";
import { Agreement } from "./screens/agreement";
import { Developers } from "./screens/developers";
import { Entry } from "./screens/entry";
import { Explore } from "./screens/explore";
import { MoneyPage } from "./screens/money";
import { Onboarding } from "./screens/onboarding";
import { Workspace } from "./screens/workspace";
import { Controls, Shell } from "./shell";
import { Field, gather } from "./ui/field";

const Landing = lazy(() => import("./screens/landing"));

function App() {
  const { path, parts } = useRoute(), store = useStore(), { signedIn } = store;
  const inside = !["/", ""].includes(path) && parts[0] !== "auth";
  useEffect(() => { if (inside && !signedIn && parts[0] !== "explore") go("/auth/sign-in", "none", true); }, [inside, signedIn, parts]);
  // A new page starts at its heading, also for people who do not see it change. The first page and the stages of one agreement leave the keyboard's place alone.
  const page = parts[0] === "agreements" ? parts[1] : path, before = useRef(page);
  useEffect(() => { if (before.current !== page && !page.startsWith("/auth")) window.document.querySelector<HTMLElement>("main [data-first], main:not(:has([data-first])) h1")?.focus({ preventScroll: true }); before.current = page; }, [page]);
  // Out of the way in, the strands become the cords of the page behind it.
  const outside = parts[0] === "auth" || parts[0] === "onboarding", came = useRef(false);
  useLayoutEffect(() => { if (came.current && !outside) gather(); came.current = outside; }, [outside]);
  if (!parts.length) return <Suspense fallback={<div className="entry" />}><Landing /></Suspense>;
  return <><Field />{parts[0] === "auth" ? <Entry /> : parts[0] === "onboarding" ? <Onboarding /> : <Shell>{parts[0] === "agreements" && parts[1] ? <Agreement key={parts[1]} id={parts[1]} /> : parts[0] === "explore" ? <Explore /> : parts[0] === "settlements" ? <MoneyPage /> : parts[0] === "developers" ? <Developers key={store.who} /> : parts[0] === "settings" ? <Account key={store.who} /> : <Workspace />}</Shell>}</>;
}

load().then(() => createRoot(document.getElementById("root")!).render(<StrictMode><App /><Controls /></StrictMode>),
  error => { document.getElementById("root")!.textContent = String(error instanceof Error ? error.message : error); });
