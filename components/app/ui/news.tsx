import { useMemo, useRef, useState } from "react";
import type { Row } from "@/lib/app-data/board";
import { vectorApi } from "@/lib/app-data/client";
import { useLive, useNow } from "@/lib/app-data/live";
import { newsOf, type News } from "@/lib/app-data/news";
import { count, day, lower } from "@/lib/app-data/words";
import { useVectorApp } from "../app-provider";
import { go } from "../route";
import { Button, Tray } from "./kit";
import { Seal } from "./seal";
import { Failed } from "./sheet";

/** What happened to the agreements of this account, asked again every minute while somebody looks. */
export function useNews(wanted: boolean, known: Map<string, Row>) {
  const live = useLive(wanted ? "news" : null, () => vectorApi.listNotifications(false), { every: 60_000 }), { data } = live;
  const news = useMemo(() => data && newsOf(data.notifications, id => known.get(id)?.role ?? null), [data, known]);
  return { ...live, news, fresh: news?.filter(item => item.fresh).length ?? 0 };
}

/** The bell. That nothing could be loaded is something else than that nothing happened. */
export function Bell({ from: { news, fresh, error }, onOpen }: { from: ReturnType<typeof useNews>; onOpen: () => void }) {
  const unknown = !news && Boolean(error);
  return (
    <button type="button" className="bar-icon" aria-label={unknown ? "Notifications, which could not be loaded" : fresh ? `Notifications, news about ${lower(count(fresh, "agreement"))}` : "Notifications"} onClick={onOpen}>
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M4.500 13.500V9a5.500 5.500 0 0 1 11 0v4.500l1.200 1.700H3.300zM8 17.300h4" /></svg>{unknown ? <i data-unknown>?</i> : fresh > 0 && <i>{fresh}</i>}
    </button>
  );
}

export function NewsTray({ open, onClose, known, from }: { open: boolean; onClose: () => void; known: Map<string, Row>; from: ReturnType<typeof useNews> }) {
  const { notify } = useVectorApp(), now = useNow(), { news, fresh, error, away, again } = from, [saving, setSaving] = useState(false), [refused, setRefused] = useState(false), box = useRef<HTMLDivElement>(null);
  const read = async (ids: string[]) => { await vectorApi.markNotificationsRead(ids); await again(); };
  async function all() {
    setSaving(true); setRefused(false);
    // The button goes away with the last new entry, so the keyboard's place moves to the list.
    try { await read(news!.flatMap(item => item.unread)); box.current?.focus(); } catch { setRefused(true); } finally { setSaving(false); }
  }
  function follow(item: News) {
    onClose();
    if (item.unread.length) read(item.unread).catch(() => notify("Vector could not save that you have read this. It stays marked as new.", "fail"));
    go(`/agreements/${item.id}`, "open");
  }
  const parts: [string, News[]][] = !news ? [] : fresh ? [["New", news.filter(item => item.fresh)], ["Earlier", news.filter(item => !item.fresh)]] : [["", news]];
  return (
    <Tray open={open} onClose={onClose} title="What happened">
      {!news ? error ? <Failed error={error} again={again} /> : <div className="news-coming" role="status" aria-label="Loading what happened"><i className="bone" /><i className="bone" /><i className="bone" /></div> : <div ref={box} tabIndex={-1} className="news-all">
        {Boolean(error) && <p className="tray-text news-old" role="status">{away ? "Vector does not answer right now. This is what it said last." : "The newest could not be loaded just now, so something may be missing here."} <button type="button" className="inline" onClick={() => void again()}>Try again</button></p>}
        {!news.length && <p className="tray-text">Nothing yet. Vector writes here when something happens to an agreement of yours.</p>}
        {parts.map(([title, items]) => items.length > 0 && (
          <section key={title}>{title && <header><h3>{title}</h3>{title === "New" && <Button look="text" busy={saving} onClick={() => void all()}>{saving ? "Marking them" : "Mark all as read"}</Button>}</header>}
            {title === "New" && refused && <p className="problem" role="alert">Vector could not save that. Everything here stays marked as new.</p>}
            <ul className="news">{items.map(item => <li key={item.id} data-new={item.fresh || undefined}><button type="button" onClick={() => follow(item)}><Seal print={known.get(item.id)?.seal ?? null} size={34} wires={3} /><span><strong>{item.title}</strong><span>{item.text}</span><time dateTime={item.at}>{day(item.at, now)}</time></span></button></li>)}</ul></section>
        ))}
      </div>}
    </Tray>
  );
}
