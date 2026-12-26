"use client";

import React, { useState } from "react";
import type { InputDescriptor } from "@/lib/app-data/types";

export type Config = Record<string, unknown>;
export const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
export const record = (value: unknown): Config => value && typeof value === "object" && !Array.isArray(value) ? value as Config : {};

/** The part of a list that a person types: the text stays as typed, so an empty new entry does not disappear. */
function useEntries(value: string[], separator: "\n" | ",", onChange: (value: string[]) => void) {
  const joint = separator === "," ? ", " : separator;
  const [text, setText] = useState(value.join(joint));
  const entries = (raw: string) => raw.split(separator).map(item => item.trim()).filter(Boolean);
  return [entries(text).join(joint) === value.join(joint) ? text : value.join(joint), (raw: string) => { setText(raw); onChange(entries(raw)); }] as const;
}

/** One entry per line. */
export function Lines({ id, label, hint, value, disabled, placeholder, onChange }: { id: string; label: string; hint?: string; value: string[]; disabled: boolean; placeholder?: string; onChange: (value: string[]) => void }) {
  const [shown, type] = useEntries(value, "\n", onChange);
  return (
    <div className="va-field">
      <label className="va-label" htmlFor={id}>{label}</label>
      <textarea id={id} className="va-textarea va-mono" rows={Math.max(2, shown.split("\n").length)} disabled={disabled} value={shown} placeholder={placeholder} aria-describedby={hint ? `${id}-hint` : undefined} onChange={event => type(event.target.value)} />
      {hint && <div className="va-hint" id={`${id}-hint`}>{hint}</div>}
    </div>
  );
}

/** Entries on one line, with commas between them. */
export function Entries({ id, label, value, disabled, placeholder, onChange }: { id: string; label: string; value: string[]; disabled: boolean; placeholder?: string; onChange: (value: string[]) => void }) {
  const [shown, type] = useEntries(value, ",", onChange);
  return (
    <div className="va-field">
      <label className="va-label" htmlFor={id}>{label}</label>
      <input id={id} className="va-input va-mono" disabled={disabled} value={shown} placeholder={placeholder} onChange={event => type(event.target.value)} />
    </div>
  );
}

/** The fields that the settings of a check are made of. `set` replaces the given settings. */
export function controls({ id, disabled, inputs, set }: { id: string; disabled: boolean; inputs: InputDescriptor[]; set: (patch: Config) => void }) {
  const text = (field: string, label: string, current: unknown, update: (value: string) => void, options: { hint?: string; placeholder?: string; wide?: boolean } = {}) => (
    <div className={options.wide ? "va-field va-field-wide" : "va-field"}>
      <label className="va-label" htmlFor={`${id}-${field}`}>{label}</label>
      <input id={`${id}-${field}`} className="va-input va-mono" disabled={disabled} value={typeof current === "string" ? current : ""} placeholder={options.placeholder} onChange={event => update(event.target.value)} />
      {options.hint && <div className="va-hint">{options.hint}</div>}
    </div>
  );
  const number = (field: string, label: string, current: unknown, update: (value: number | undefined) => void, suffix?: string) => (
    <div className="va-field">
      <label className="va-label" htmlFor={`${id}-${field}`}>{label}</label>
      <input id={`${id}-${field}`} className="va-input" type="number" step="any" disabled={disabled} value={typeof current === "number" ? current : ""} onChange={event => update(event.target.value === "" ? undefined : Number(event.target.value))} />
      {suffix && <div className="va-hint">{suffix}</div>}
    </div>
  );
  const file = (field: string, label: string, current: unknown, update: (value: string | undefined) => void, none?: string) => {
    const chosen = typeof current === "string" ? current : "";
    return (
      <div className="va-field">
        <label className="va-label" htmlFor={`${id}-${field}`}>{label}</label>
        <select id={`${id}-${field}`} className="va-select" disabled={disabled} value={chosen} onChange={event => update(event.target.value || undefined)}>
          <option value="">{none ?? "Choose a file"}</option>
          {chosen && !inputs.some(item => item.name === chosen) && <option value={chosen}>{chosen} (not added yet)</option>}
          {inputs.map(item => <option key={item.name} value={item.name}>{item.name}{item.visibility === "hidden" ? " (hidden)" : ""}</option>)}
        </select>
      </div>
    );
  };
  const checks = (label: string, names: string[], chosen: string[], update: (value: string[]) => void, empty: string) => (
    <fieldset className="va-choices" disabled={disabled}>
      <legend className="va-label">{label}</legend>
      {[...new Set([...names, ...chosen])].map(name => (
        <label key={name}><input type="checkbox" checked={chosen.includes(name)} onChange={event => update(event.target.checked ? [...chosen, name] : chosen.filter(item => item !== name))} /> <span className="va-mono">{name}</span>{inputs.some(item => item.name === name && item.visibility === "hidden") ? " (hidden)" : ""}{names.includes(name) ? "" : " (not added yet)"}</label>
      ))}
      {!names.length && !chosen.length && <div className="va-hint">{empty}</div>}
    </fieldset>
  );
  const choice = (field: string, label: string, options: readonly (readonly [string, string])[], current: string, update: (value: string) => void) => (
    <div className="va-field">
      <label className="va-label" htmlFor={`${id}-${field}`}>{label}</label>
      <select id={`${id}-${field}`} className="va-select" disabled={disabled} value={current} onChange={event => update(event.target.value)}>
        {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select>
    </div>
  );
  const flag = (label: string, checked: boolean, update: (checked: boolean) => void) => (
    <label className="va-check-toggle"><input type="checkbox" disabled={disabled} checked={checked} onChange={event => update(event.target.checked)} /> {label}</label>
  );
  const rows = <T extends Config>(field: string, items: T[], fresh: T, add: string, minimum: number, render: (item: T, update: (patch: Config) => void, index: number) => React.ReactNode) => (
    <div className="va-stack-sm">
      {items.map((item, index) => (
        <div key={index} className="va-check-row">
          {render(item, patch => { const next = { ...item, ...patch }; for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key]; set({ [field]: items.map((other, at) => at === index ? next : other) }); }, index)}
          {!disabled && items.length > minimum && <button type="button" className="va-btn va-btn-ghost va-btn-sm" aria-label={`Remove ${add.replace("Add a ", "")} ${index + 1}`} onClick={() => set({ [field]: items.filter((_, at) => at !== index) })}>Remove</button>}
        </div>
      ))}
      {!disabled && <div><button type="button" className="va-btn va-btn-sm" onClick={() => set({ [field]: [...items, fresh] })}>{add}</button></div>}
    </div>
  );
  return { text, number, file, checks, choice, flag, rows };
}
export type Controls = ReturnType<typeof controls>;
