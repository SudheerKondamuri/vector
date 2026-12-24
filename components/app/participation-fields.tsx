"use client";

import React, { useState } from "react";
import type { AgreementDraft, ParticipationMode } from "@/lib/app-data/types";

type Terms = NonNullable<AgreementDraft["participation"]>;

const UNITS = [["minutes", 1], ["hours", 60], ["days", 1440]] as const;
const fitting = (minutes: number) => [...UNITS].reverse().find(([, size]) => minutes % size === 0)![1];

/** A length of time, kept in minutes. The unit is only how it is shown and typed. */
function DurationField({ id, label, hint, value, unit, empty, disabled, onChange }: {
  id: string; label: string; hint: string; value: number | undefined; unit: number; empty: string; disabled: boolean; onChange: (minutes: number | undefined) => void;
}) {
  // Stays as it is while a number is typed; until then it is the largest unit that is exact.
  const [chosen, setChosen] = useState<number | null>(null);
  const size = chosen && (value === undefined || value % chosen === 0) ? chosen : value === undefined ? unit : fitting(value);
  return (
    <div className="va-field">
      <label className="va-label" htmlFor={id}>{label}</label>
      <div style={{ display: "flex", gap: 6 }}>
        <input id={id} type="number" min={1} step={1} className="va-input va-num" style={{ minWidth: 0 }} disabled={disabled} placeholder={empty} value={value === undefined ? "" : value / size}
          onChange={event => { setChosen(size); onChange(event.target.value ? Math.round(Number(event.target.value)) * size : undefined); }} />
        <select aria-label={`Unit of ${label.toLowerCase()}`} className="va-select" style={{ width: "auto" }} disabled={disabled} value={size}
          onChange={event => { const next = Number(event.target.value); setChosen(next); if (value !== undefined) onChange((value / size) * next); }}>
          {UNITS.map(([name, minutes]) => <option key={name} value={minutes}>{name}</option>)}
        </select>
      </div>
      <span className="va-hint">{hint}</span>
    </div>
  );
}

const MODES: [ParticipationMode, string, string][] = [
  ["open", "Several at once, one winner", "Anybody can take a slot and submit. Good when you want to compare results. Everybody but the winner works for nothing."],
  ["claim", "One at a time, first come", "Whoever claims the task first works on it alone. If they do not finish, it is free for the next person."],
  ["assigned", "One at a time, chosen by you", "People tell you how they would do it, and you choose one. If they do not finish, you choose again."],
];

/** The rest of the draft that follows from who does the work: with one at a time there is one slot and nothing to rank. */
export function withMode(draft: AgreementDraft, mode: ParticipationMode): AgreementDraft {
  const { maxReservationsPerAccount, cooldownMinutes, reservationMinutes, ...rest } = draft.participation ?? {};
  if (mode === "open") return { ...draft, capacity: draft.capacity === 1 ? 5 : draft.capacity, participation: { ...rest, reservationMinutes, maxReservationsPerAccount, cooldownMinutes, mode } };
  return { ...draft, capacity: 1, selection: { method: "first-valid" },
    participation: { ...rest, mode, reservationMinutes: reservationMinutes ?? 1440, ...(mode === "claim" ? { maxReservationsPerAccount: maxReservationsPerAccount ?? 1, cooldownMinutes } : {}) } };
}

export function ModeField({ mode, disabled, onChange }: { mode: ParticipationMode; disabled: boolean; onChange: (mode: ParticipationMode) => void }) {
  return (
    <fieldset className="va-choices" disabled={disabled}>
      <legend className="va-label">Who does the work?</legend>
      {MODES.map(([value, title, text]) => (
        <label key={value} style={{ alignItems: "flex-start", padding: "4px 0" }}>
          <input type="radio" name="participation-mode" style={{ marginTop: 3 }} value={value} checked={mode === value} onChange={() => onChange(value)} />
          <span><span style={{ fontWeight: 600 }}>{title}</span><span className="va-hint" style={{ display: "block", maxWidth: "80ch" }}>{text}</span></span>
        </label>
      ))}
    </fieldset>
  );
}

export function TimeAndTries({ terms, disabled, onChange }: { terms: Terms; disabled: boolean; onChange: (patch: Partial<Terms>) => void }) {
  const mode = terms.mode ?? "open";
  const number = (key: "maxReservationsPerAccount" | "maxRevisions", id: string, label: string, hint: string, empty: string, max: number) => (
    <div className="va-field">
      <label className="va-label" htmlFor={id}>{label}</label>
      <input id={id} type="number" min={1} max={max} className="va-input va-num" disabled={disabled} value={terms[key] ?? ""} placeholder={empty}
        onChange={event => onChange({ [key]: event.target.value ? Number(event.target.value) : undefined })} />
      <span className="va-hint">{hint}</span>
    </div>
  );
  return (
    <div className="va-grid-3">
      <DurationField id="draft-res-minutes" label="Time to submit" unit={mode === "open" ? 1 : 60} empty={mode === "open" ? "30" : ""} disabled={disabled} value={terms.reservationMinutes}
        hint={mode === "open" ? "From taking a slot, at most until the deadline. Up to 7 days." : "From getting the task, at most until the deadline. Up to 7 days."} onChange={reservationMinutes => onChange({ reservationMinutes })} />
      <DurationField id="draft-max-hold" label="Can be extended to" unit={60} empty="Not at all" disabled={disabled} value={terms.maxHoldMinutes}
        hint="The longest total, if the participant asks for more time. Up to 30 days." onChange={maxHoldMinutes => onChange({ maxHoldMinutes })} />
      {number("maxRevisions", "draft-max-revisions", "Submissions per participant", "With more than one, participants can correct their work until the deadline, and you can ask them for changes. Each attempt is checked and tells them more about hidden checks.", "1", 10)}
      {mode !== "assigned" && number("maxReservationsPerAccount", "draft-max-res", mode === "claim" ? "Claims per account" : "Reservations per account", mode === "claim" ? "So that nobody can keep the task by claiming it again and again." : "Counts released and lapsed reservations too.", mode === "claim" ? "" : "No limit", 1000)}
      {mode !== "assigned" && <DurationField id="draft-cooldown" label="Pause before trying again" unit={1} empty="None" disabled={disabled} value={terms.cooldownMinutes} hint="After giving up a place or letting it lapse. Up to 1 day." onChange={cooldownMinutes => onChange({ cooldownMinutes })} />}
    </div>
  );
}
