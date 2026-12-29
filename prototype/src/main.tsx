import { lazy, StrictMode, Suspense, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { load, useStore } from "./data";
import { go, useRoute } from "./router";
import { Agreement } from "./screens/agreement";
import { Developers } from "./screens/developers";
import { Entry } from "./screens/entry";
import { Explore } from "./screens/explore";
import { Onboarding } from "./screens/onboarding";
import { Workspace } from "./screens/workspace";
import { Controls, Shell } from "./shell";

const Landing = lazy(() => import("./screens/landing"));

function App() {
  const { path, parts } = useRoute(), { signedIn } = useStore();
  const inside = !["/", ""].includes(path) && parts[0] !== "auth";
  useEffect(() => { if (inside && !signedIn && parts[0] !== "explore") go("/auth/sign-in", "none", true); }, [inside, signedIn, parts]);
  // A new page starts at its heading, also for people who do not see it change. The first page and the stages of one agreement leave the keyboard's place alone.
  const page = parts[0] === "agreements" ? parts[1] : path, before = useRef(page);
  useEffect(() => { if (before.current !== page && !page.startsWith("/auth")) window.document.querySelector<HTMLElement>("main h1")?.focus({ preventScroll: true }); before.current = page; }, [page]);
  if (!parts.length) return <Suspense fallback={<div className="entry" />}><Landing /></Suspense>;
  if (parts[0] === "auth" || (!signedIn && parts[0] !== "explore")) return <Entry />;
  if (parts[0] === "onboarding") return <Onboarding />;
  return <Shell>{parts[0] === "agreements" && parts[1] ? <Agreement key={parts[1]} id={parts[1]} /> : parts[0] === "explore" ? <Explore /> : parts[0] === "developers" ? <Developers /> : <Workspace />}</Shell>;
}

load().then(() => createRoot(document.getElementById("root")!).render(<StrictMode><App /><Controls /></StrictMode>),
  error => { document.getElementById("root")!.textContent = String(error instanceof Error ? error.message : error); });
