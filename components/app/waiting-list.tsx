"use client";

import React, { useState } from "react";
import Link from "next/link";
import { formatRelativeTime, formatShortTimestamp, inboxHref } from "@/lib/app-data/selectors";
import type { Inbox, InboxItem } from "@/lib/app-data/types";

const SHOWN = 6;
const DAY = 86_400_000;

function Entry({ item }: { item: InboxItem }) {
  const soon = item.expected && item.due !== null && Date.parse(item.due) - Date.now() < DAY;
  return (
    <li>
      <Link href={inboxHref(item)} className="va-waiting-item">
        <span className="va-waiting-what">
          <span className="va-row-title">{item.label}</span>
          <span className="va-waiting-task">{item.title}</span>
          <span className="va-waiting-why">{item.text}</span>
        </span>
        {item.due && <time dateTime={item.due} title={formatShortTimestamp(item.due)} className="va-waiting-due va-num" data-soon={soon}>{formatRelativeTime(item.due)}</time>}
      </Link>
    </li>
  );
}

/** What waits for this account, in all of its roles. What nobody waits for is folded away. */
export function WaitingList({ items, incomplete }: Pick<Inbox, "items" | "incomplete">) {
  const [all, setAll] = useState(false);
  const expected = items.filter(item => item.expected);
  const possible = items.filter(item => !item.expected);
  if (!items.length && !incomplete) return null;
  const shown = all ? expected : expected.slice(0, SHOWN);
  const key = (item: InboxItem) => `${item.taskId} ${item.action}`;
  return (
    <section className="va-waiting" aria-labelledby="waiting-title">
      <h2 id="waiting-title" className="va-section-title">{expected.length ? "Waiting for you" : "Nothing is waiting for you"}</h2>
      {shown.length > 0 && <ul className="va-waiting-list">{shown.map(item => <Entry key={key(item)} item={item} />)}</ul>}
      {expected.length > shown.length && <button type="button" className="va-btn va-btn-sm" onClick={() => setAll(true)}>Show all {expected.length}</button>}
      {possible.length > 0 && (
        <details className="va-details">
          <summary>You can also do {possible.length === 1 ? "one other thing" : `${possible.length} other things`}</summary>
          <ul className="va-waiting-list">{possible.map(item => <Entry key={key(item)} item={item} />)}</ul>
        </details>
      )}
      {incomplete && <p className="va-hint">Only your 100 newest running tasks are checked here. The list below has all of them.</p>}
    </section>
  );
}

/** After a restore from a backup. Only the people who did it can tell what is missing. */
export function RestoreNotice({ restored }: Pick<Inbox, "restored">) {
  if (!restored) return null;
  return (
    <div className="va-callout" data-tone="warn" role="status">
      <div>
        <div className="va-callout-title">Some records are missing</div>
        <div>{restored.text}</div>
        <div className="va-hint va-num">Missing: {formatShortTimestamp(restored.from)} to {formatShortTimestamp(restored.until)}</div>
      </div>
    </div>
  );
}
