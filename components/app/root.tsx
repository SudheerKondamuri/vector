"use client";

import { Component, Suspense, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { oldAddress, pageOf, placeFor, type Page } from "@/lib/app-data/pages";
import { useVectorApp, VectorAppProvider } from "./app-provider";
import { Earlier, earlierAddress, isBuilt } from "./earlier";
import { Brand, Frame } from "./frame";
import { Messages } from "./messages";
import { Follow, go, onPrepare, pageKey, useHistory, useRoute } from "./route";
import { Missing, Notice, Offline, Waiting } from "./screens/states";
import { comeIn, Field, settle } from "./ui/field";
import { Button } from "./ui/kit";

const agreement = () => import("./screens/agreement");
/** The code of every page, fetched when somebody is about to open it. An agreement is written on the page on which it is read later. */
const CODE: Partial<Record<Page, () => Promise<{ default: ComponentType }>>> = {
  entry: () => import("./screens/entry"),
  onboarding: () => import("./screens/onboarding"),
  workspace: () => import("./screens/workspace"),
  explore: () => import("./screens/explore"),
  money: () => import("./screens/money"),
  developers: () => import("./screens/developers"),
  account: () => import("./screens/account"),
  administration: () => import("./screens/administration"),
  agreement, draft: agreement,
};
const ready = new Map<Page, ComponentType>(), coming = new Map<Page, Promise<void>>(), broken = new Set<Page>(), watchers = new Set<() => void>();
const watch = (listener: () => void) => { watchers.add(listener); return () => { watchers.delete(listener); }; };
let version = 0;
function fetchPage(page: Page): Promise<void> {
  const load = CODE[page];
  if (!load || ready.has(page)) return Promise.resolve();
  const running = coming.get(page) ?? load().then(code => { ready.set(page, code.default); broken.delete(page); }, () => { broken.add(page); }).finally(() => { coming.delete(page); version++; watchers.forEach(call => call()); });
  coming.set(page, running);
  return running;
}
onPrepare(path => { const page = pageOf(path); return page && CODE[page] && !ready.has(page) ? fetchPage(page) : null; });

/** A page that breaks does not take the others with it. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <main id="main"><Notice title="This page broke." then="Your work is safe." actions={<><Button look="main" onClick={() => window.location.reload()}>Load it again</Button><Button onClick={() => window.location.assign("/workspace")}>To your workspace</Button></>}>Something in the page went wrong, not in your agreements. If it happens again, tell the people who run this Vector what you did last.</Notice></main> : this.props.children; }
}

function Screen({ page }: { page: Page }) {
  useSyncExternalStore(watch, () => version, () => 0);
  useEffect(() => { void fetchPage(page); }, [page]);
  const Page = ready.get(page);
  if (Page) return <Page />;
  if (broken.has(page)) return <main id="main"><Notice title="This page did not load." then="The connection may be weak, or Vector was updated." actions={<Button look="main" onClick={() => window.location.reload()}>Load it again</Button>} /></main>;
  return <Waiting what="Loading the page" />;
}

/** Everything between the address and the page: who may see it, what stands around it, and how one page turns into the next. */
function Application({ font }: { font: string }) {
  useHistory();
  const { at, path, parts, query } = useRoute(), { user, access, authLoading, unreachable, left, refreshSession } = useVectorApp();
  const known = Boolean(at) && path !== "/", hash = known ? window.location.hash : "", old = known ? oldAddress(path, query, hash) : null, earlier = old !== null && !isBuilt(old);
  const place = !known ? { state: "waiting" as const } : placeFor(earlier ? "/workspace" : path, earlier ? new URLSearchParams() : query, { user, access, loading: authLoading, away: Boolean(unreachable), left, hash });
  const page = "page" in place ? place.page : null, to = "to" in place ? place.to : page && !earlier && !isBuilt(path) ? earlierAddress(path) : null, before = earlier || (page !== null && to === null && !isBuilt(path));
  const way = page === "entry" || page === "onboarding", paper = page === "agreement" || page === "draft", spot = !page ? null : paper ? `agreement/${pageKey(parts[1])}` : way ? path : page, last = useRef<string | null>(null), came = useRef(false);
  useEffect(() => { if (to) go(to, "none", true); }, [to]);
  useLayoutEffect(() => { if (came.current && page && !way) comeIn(); if (page) came.current = way; }, [page, way]);
  // The workspace and an agreement say themselves when they are drawn, because the strands arrive on their line.
  useEffect(() => { if (page && !way && page !== "workspace" && !paper) settle(); }, [page, way, paper]);
  useEffect(() => {
    if (!spot || last.current === spot) return;
    const first = last.current === null; last.current = spot;
    if (first) return;
    const frame = window.requestAnimationFrame(() => (document.querySelector<HTMLElement>("main [data-first]") ?? document.querySelector<HTMLElement>("main h1"))?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [spot]);
  // Whoever works here opens the other pages too, so their code comes while nothing else happens.
  useEffect(() => { if (!user) return; const timer = window.setTimeout(() => { for (const each of Object.keys(CODE) as Page[]) if (each !== "entry" && (each !== "administration" || user.isAdmin)) void fetchPage(each); }, 2500); return () => window.clearTimeout(timer); }, [user]);

  const alone = (children: ReactNode) => <div className="app"><header className="bar"><Brand to="/" /></header>{children}</div>;
  return (
    <>
      <div className={`${font} vector`} data-page={before ? undefined : ""}>
        <Field />
        {before ? null : to || !known || ("state" in place && place.state === "waiting") ? alone(<Waiting />)
          : "state" in place && place.state === "away" ? alone(<main id="main"><Offline what="It cannot tell who is signed in." retry={refreshSession} /></main>)
          : "state" in place ? user ? <Frame key={user.id}><main id="main"><Missing signedIn /></main></Frame> : alone(<main id="main"><Missing signedIn={false} /></main>)
          : <Guard key={spot}>{way ? <Screen page={page!} /> : <Frame key={user?.id ?? "visitor"}><Screen page={paper ? "agreement" : page!} /></Frame>}</Guard>}
        <Messages />
      </div>
      {before && <Earlier path={path} />}
    </>
  );
}

export function Root({ font }: { font: string }) {
  return <VectorAppProvider><Suspense fallback={null}><Follow /></Suspense><Application font={font} /></VectorAppProvider>;
}
