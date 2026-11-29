"use client";

import { useCallback, useEffect, useState } from "react";

export interface TaskDraft {
  title: string; description: string; primary: string; backup: string; agent: string;
  deadline: string; reward: string; primaryFee: string; backupFee: string; improvement: string;
}
export function newTaskDraft(): TaskDraft {
  const next = new Date(Date.now() + 7 * 86400000);
  return { title: "", description: "", primary: "", backup: "", agent: "", deadline: new Date(next.getTime() - next.getTimezoneOffset() * 60000).toISOString().slice(0, 16), reward: "", primaryFee: "0", backupFee: "0", improvement: "20" };
}
const fieldLimits: Record<keyof TaskDraft, number> = { title: 160, description: 6000, primary: 100, backup: 100, agent: 100, deadline: 40, reward: 100, primaryFee: 100, backupFee: 100, improvement: 30 };
function parseDraft(raw: string | null): TaskDraft | null {
  if (!raw || raw.length > 16000) return null;
  const value = JSON.parse(raw);
  if (value?.version !== 1 || !value.fields || typeof value.fields !== "object") return null;
  const fields = {} as TaskDraft;
  for (const key of Object.keys(fieldLimits) as (keyof TaskDraft)[]) {
    if (typeof value.fields[key] !== "string" || value.fields[key].length > fieldLimits[key]) return null;
    fields[key] = value.fields[key];
  }
  return fields;
}

/** Keeps an unfinished, unsigned brief in this tab, isolated by signed-in identity. */
export function useTaskDraft(userId: string) {
  const [draft, setDraft] = useState<TaskDraft>(newTaskDraft);
  const [loadedUserId, setLoadedUserId] = useState("");
  const [dirty, setDirty] = useState(false);
  const [restored, setRestored] = useState(false);
  const [storageError, setStorageError] = useState("");
  const [saved, setSaved] = useState(false);
  const key = `vector-task-draft:${userId}`;
  useEffect(() => {
    try {
      const existing = parseDraft(sessionStorage.getItem(key));
      setDraft(existing || newTaskDraft()); setRestored(Boolean(existing)); setSaved(Boolean(existing)); setStorageError("");
    } catch { setDraft(newTaskDraft()); setStorageError("This browser could not restore a saved brief. Keep this page open while completing the form."); }
    setDirty(false); setLoadedUserId(userId);
  }, [key, userId]);
  useEffect(() => {
    if (loadedUserId !== userId || !dirty) return;
    try { sessionStorage.setItem(key, JSON.stringify({ version: 1, fields: draft })); setSaved(true); setStorageError(""); }
    catch { setSaved(false); setStorageError("Your brief could not be saved in this browser tab. Copy any work you need before leaving this form."); }
  }, [draft, dirty, key, loadedUserId, userId]);
  const update = useCallback(<K extends keyof TaskDraft>(field: K, value: TaskDraft[K]) => { setDirty(true); setDraft(previous => ({ ...previous, [field]: value })); }, []);
  const clear = useCallback(() => {
    setDirty(false); setDraft(newTaskDraft()); setRestored(false); setSaved(false);
    try { sessionStorage.removeItem(key); setStorageError(""); }
    catch { setStorageError("The saved brief could not be removed from this browser tab."); }
  }, [key]);
  return { draft, update, clear, ready: loadedUserId === userId, restored, saved, storageError };
}
