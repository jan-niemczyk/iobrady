/**
 * Obecność przy edycji: kto ma otwarty ten sam element (w pamięci procesu, bez zapisu w bazie).
 * Wpis wygasa, gdy przeglądarka przestaje się zgłaszać.
 */
const TTL_MS = 45_000;
type Entry = { userId: string; name: string; since: number; at: number };
const g = globalThis as unknown as { __iob_presence?: Map<string, Map<string, Entry>> };
if (!g.__iob_presence) g.__iob_presence = new Map();
const store = g.__iob_presence;

export const PRESENCE_KEY = /^[a-z-]{2,30}:[A-Za-z0-9_-]{1,64}$/;

export function touchPresence(key: string, tabId: string, user: { id: string; name: string }) {
  const now = Date.now();
  let m = store.get(key);
  if (!m) { m = new Map(); store.set(key, m); }
  const prev = m.get(tabId);
  m.set(tabId, { userId: user.id, name: user.name, since: prev?.since ?? now, at: now });
  for (const [k, v] of m) if (now - v.at > TTL_MS) m.delete(k);
  if (store.size > 5000) for (const k of [...store.keys()].slice(0, 1000)) store.delete(k);
}

export function leavePresence(key: string, tabId: string) {
  store.get(key)?.delete(tabId);
}

/** Inne osoby przy tym elemencie (bez bieżącej osoby, także z jej innych kart). */
export function othersAt(key: string, userId: string): { name: string; since: string }[] {
  const now = Date.now();
  const out = new Map<string, { name: string; since: number }>();
  for (const v of store.get(key)?.values() ?? []) {
    if (now - v.at > TTL_MS || v.userId === userId) continue;
    const p = out.get(v.userId);
    if (!p || v.since < p.since) out.set(v.userId, { name: v.name, since: v.since });
  }
  return [...out.values()].map((x) => ({ name: x.name, since: new Date(x.since).toISOString() }));
}
