/**
 * Plan sali (rozdz. 18.2-18.6) - funkcje wspólne dla serwera, projektanta i ekranu sali. Bez Reacta.
 *
 * Układ to lista elementów w układzie współrzędnych x -600..600, y -360..360 (rzut z góry,
 * oś y w dół, prowadzący u góry). Plan nie zawiera składu osobowego: przydział miejsc jest
 * zapisywany osobno przy posiedzeniu, a przy głosowaniu powstaje migawka.
 */

export type ItemKind = "seat" | "desk" | "oval" | "podium";

export interface PlanItem {
  id: string;
  k: ItemKind;
  x: number;
  y: number;
  /** Obrót w stopniach (dla miejsca: kierunek patrzenia). */
  a: number;
  w: number;
  h: number;
  /** Numer miejsca; brak = kolejny numer wg kolejności. */
  label?: string;
  /** Miejsce bez prawa głosu (np. dla gości). */
  noVote?: boolean;
  /** Sektor (indeks grupy z polecenia „Generuj sektory”). */
  sector?: number;
  /** Pierścień wokół stołu (owal bez wypełnienia). */
  ring?: boolean;
}

export const LIMITS = { maxItems: 1100, maxSeats: 500, x: 600, y: 360, minGap: 20 } as const;

let idSeq = 0;
export function newItemId(): string {
  idSeq = (idSeq + 1) % 1e6;
  return `i${Date.now().toString(36)}${idSeq.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Sprawdza i normalizuje elementy (dane z pliku, z API). Zwraca null przy niepoprawnym układzie. */
export function sanitizeItems(raw: unknown): PlanItem[] | null {
  if (!Array.isArray(raw) || raw.length > LIMITS.maxItems) return null;
  const out: PlanItem[] = [];
  const ids = new Set<string>();
  for (const o of raw) {
    if (!o || typeof o !== "object") return null;
    const r = o as Record<string, unknown>;
    if (!["seat", "desk", "oval", "podium"].includes(r.k as string)) return null;
    const x = r.x, y = r.y, a = r.a ?? 0, w = r.w ?? 0, h = r.h ?? 0;
    if (![x, y, a, w, h].every(fin)) return null;
    if (Math.abs(x as number) > LIMITS.x || Math.abs(y as number) > LIMITS.y) return null;
    if ((w as number) < 0 || (w as number) > 1200 || (h as number) < 0 || (h as number) > 720 || Math.abs(a as number) > 360) return null;
    let id = typeof r.id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(r.id) ? r.id : newItemId();
    if (ids.has(id)) id = newItemId();
    ids.add(id);
    const item: PlanItem = { id, k: r.k as ItemKind, x: x as number, y: y as number, a: a as number, w: w as number, h: h as number };
    if (item.k === "seat") {
      item.w = 0; item.h = 0;
      if (typeof r.label === "string" && r.label.trim()) item.label = r.label.trim().slice(0, 8);
      if (r.noVote === true) item.noVote = true;
      if (Number.isInteger(r.sector) && (r.sector as number) >= 0 && (r.sector as number) < 40) item.sector = r.sector as number;
    }
    if (item.k === "oval" && r.ring === true) item.ring = true;
    out.push(item);
  }
  if (out.filter((i) => i.k === "seat").length > LIMITS.maxSeats) return null;
  return out;
}

export const seatsOf = (items: PlanItem[]) => items.filter((i) => i.k === "seat");

/** Numer miejsca do wyświetlenia (etykieta albo kolejny numer). */
export function seatNumbers(items: PlanItem[]): Map<string, string> {
  const m = new Map<string, string>();
  let n = 0;
  for (const s of seatsOf(items)) { n++; m.set(s.id, s.label ?? String(n)); }
  return m;
}

export interface PlanCheck {
  /** Miejsca nachodzące na siebie lub zbyt blisko. */
  collisions: string[];
  /** Miejsca nachodzące na stoły. */
  onTables: string[];
  duplicateNumbers: string[];
  /** Brakujące numery w ciągu 1..max. */
  gaps: number[];
  seatCount: number;
}

function insideDesk(s: PlanItem, d: PlanItem, margin: number): boolean {
  const ang = (-d.a * Math.PI) / 180;
  const dx = s.x - d.x, dy = s.y - d.y;
  const lx = dx * Math.cos(ang) - dy * Math.sin(ang), ly = dx * Math.sin(ang) + dy * Math.cos(ang);
  if (d.k === "oval") {
    if (d.ring) return false;
    const rx = d.w / 2 - margin, ry = d.h / 2 - margin;
    return rx > 0 && ry > 0 && (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) < 1;
  }
  return Math.abs(lx) < d.w / 2 - margin && Math.abs(ly) < d.h / 2 - margin;
}

/** Kontrola przed zatwierdzeniem: kolizje, miejsca na stołach, duplikaty i przerwy w numeracji. */
export function checkPlan(items: PlanItem[]): PlanCheck {
  const seats = seatsOf(items);
  const bad = new Set<string>();
  for (let i = 0; i < seats.length; i++)
    for (let j = 0; j < i; j++)
      if (Math.hypot(seats[i].x - seats[j].x, seats[i].y - seats[j].y) < LIMITS.minGap) { bad.add(seats[i].id); bad.add(seats[j].id); }
  const desks = items.filter((i) => i.k === "desk" || i.k === "oval");
  const onTables = seats.filter((s) => desks.some((d) => insideDesk(s, d, 4))).map((s) => s.id);
  const nums = seatNumbers(items);
  const seen = new Map<string, number>();
  for (const v of nums.values()) seen.set(v, (seen.get(v) ?? 0) + 1);
  const duplicateNumbers = [...seen.entries()].filter(([, c]) => c > 1).map(([v]) => v);
  const numeric = [...nums.values()].filter((v) => /^\d+$/.test(v)).map(Number);
  const max = numeric.length ? Math.max(...numeric) : 0;
  const have = new Set(numeric);
  const gaps: number[] = [];
  for (let i = 1; i <= max && gaps.length < 50; i++) if (!have.has(i)) gaps.push(i);
  return { collisions: [...bad], onTables, duplicateNumbers, gaps, seatCount: seats.length };
}

/** Plan nadaje się do prezentacji: są miejsca, brak kolizji i duplikatów numerów. */
export function planUsable(items: PlanItem[] | null | undefined): boolean {
  if (!items) return false;
  const c = checkPlan(items);
  return c.seatCount > 0 && c.collisions.length === 0 && c.duplicateNumbers.length === 0;
}

// ─── Szablony ────────────────────────────────────────────────────────────

export const TEMPLATES = [
  { key: "hemicycle", label: "Hemicykl" },
  { key: "school", label: "Szkolny" },
  { key: "theatre", label: "Teatralny" },
  { key: "square", label: "Kwadrat" },
  { key: "rectangle", label: "Prostokąt" },
  { key: "horseshoe", label: "Podkowa" },
  { key: "u", label: "Litera U" },
  { key: "opposing", label: "Przeciwległe ławy" },
  { key: "circle", label: "Koło" },
  { key: "oval", label: "Owal" },
  { key: "herringbone", label: "Jodełka" },
  { key: "fan", label: "Wachlarz" },
  { key: "islands", label: "Wyspy" },
] as const;
export type TemplateKey = (typeof TEMPLATES)[number]["key"];

/** Układ startowy z szablonu (z orientacyjnymi stołami albo bez nich). */
export function templateItems(key: TemplateKey, withTables = true): PlanItem[] {
  const out: PlanItem[] = [];
  const pi = Math.PI;
  const seat = (x: number, y: number, a = 0) => out.push({ id: newItemId(), k: "seat", x, y, a, w: 0, h: 0 });
  const table = (x: number, y: number, w: number, h: number, a = 0) => { if (withTables) out.push({ id: newItemId(), k: "desk", x, y, w, h, a }); };
  const oval = (x: number, y: number, rx: number, ry: number, ring = false) => { if (withTables) out.push({ id: newItemId(), k: "oval", x, y, w: 2 * rx, h: 2 * ry, a: 0, ...(ring ? { ring: true } : {}) }); };

  if (key === "hemicycle" || key === "fan") {
    const fan = key === "fan", ns = fan ? [9, 11, 13, 15] : [7, 10, 14, 17];
    ns.forEach((n, j) => {
      const r = fan ? 340 + 94 * j : 178 + 94 * j, alpha = fan ? 0.805 : 1.47, base = fan ? 382 : 215;
      for (let i = 0; i < n; i++) {
        let t = (i / (n - 1) - 0.5) * 2 * alpha;
        if (n % 2 === 0) t += Math.sign(t) * 0.018;
        const x = Math.sin(t) * r, y = base - Math.cos(t) * r;
        seat(x, y, (t * 180) / pi);
        table(x - Math.sin(t) * 41, y + Math.cos(t) * 41, fan ? 47 : 54, 10, (t * 180) / pi);
      }
    });
  }
  if (key === "school" || key === "theatre" || key === "herringbone") {
    for (let j = 0; j < 6; j++) for (let i = 0; i < 8; i++) {
      const x = (i - 3.5) * 111 + Math.sign(i - 3.5) * 29 + (key === "theatre" ? (j % 2 ? 17 : -17) : 0);
      const y = (j - 2.5) * (key === "herringbone" ? 83 : 92) + (key === "herringbone" ? Math.abs(x) * 0.25 - 64 : 0);
      seat(x, y);
      table(x, y - 33, key === "theatre" ? 54 : 88, 11, key === "herringbone" ? Math.sign(x) * 14 : 0);
    }
  }
  if (key === "square" || key === "rectangle") {
    const sq = key === "square", w = sq ? 264 : 450, h = sq ? 264 : 234, n = sq ? 12 : 16, k = 24 - n;
    for (const sign of [-1, 1]) {
      for (let i = 0; i < n; i++) seat(-w + ((i + 1) * 2 * w) / (n + 1), h * sign);
      for (let i = 0; i < k; i++) seat(w * sign, -h + ((i + 1) * 2 * h) / (k + 1));
    }
    if (!sq) table(0, 0, 810, 376);
    else for (const sign of [-1, 1]) { table(0, sign * (h - 47), 2 * w - 56, 38); table(sign * (w - 47), 0, 38, 2 * h - 136); }
  }
  if (key === "horseshoe") {
    for (let j = 0; j < 2; j++) {
      const rx = 323 + 100 * j, ry = 288 + 94 * j;
      for (let i = 0; i < 14; i++) {
        const t = ((i + 0.5) * pi) / 14;
        seat(rx * Math.cos(t), 116 - ry * Math.sin(t));
        table((rx - 36) * Math.cos(t), 116 - (ry - 36) * Math.sin(t), 46, 10, (t * -180) / pi + 90);
      }
      for (const sign of [-1, 1]) for (let i = 0; i < 5; i++) { seat(rx * sign, 121 + i * 38); table((rx - 34) * sign, 121 + i * 38, 9, 29); }
    }
  }
  if (key === "u") {
    for (let j = 0; j < 2; j++) {
      const w = 325 + j * 105, h = 158 + j * 95;
      for (let i = 0; i < 10; i++) seat((i - 4.5) * ((2 * w) / 10), -h);
      table(0, -h + 39, 2 * w - 56, 14);
      for (const sign of [-1, 1]) {
        for (let i = 0; i < 7; i++) seat(sign * w, -h + ((i + 1) * (h + 251)) / 7);
        table(sign * (w - 39), 34 + (251 - h) / 2, 14, h + 185);
      }
    }
  }
  if (key === "opposing") {
    for (const sign of [-1, 1]) for (let j = 0; j < 3; j++) {
      const x = sign * (134 + j * 135);
      table(x - sign * 43, 0, 18, 520);
      for (let i = 0; i < 8; i++) seat(x, (i - 3.5) * 68, sign > 0 ? -90 : 90);
    }
  }
  if (key === "circle" || key === "oval") {
    for (let j = 0; j < 2; j++) {
      const n = 20 + 8 * j, rx = (key === "circle" ? 176 : 334) + j * 92, ry = 176 + 92 * j;
      for (let i = 0; i < n; i++) { const t = (i * 2 * pi) / n; seat(rx * Math.cos(t), ry * Math.sin(t)); }
      if (!j) oval(0, 0, rx - 44, ry - 44); else oval(0, 0, rx - 36, ry - 36, true);
    }
  }
  if (key === "islands") {
    for (let k = 0; k < 6; k++) {
      const x = ((k % 3) - 1) * 320, y = (Math.floor(k / 3) - 0.5) * 289;
      oval(x, y, 77, 66);
      for (let i = 0; i < 8; i++) { const t = ((i + 0.5) * pi) / 4; seat(x + 119 * Math.cos(t), y + 105 * Math.sin(t)); }
    }
  }
  return out;
}

// ─── Generuj sektory ─────────────────────────────────────────────────────

export type SectorKind = "HEMICYCLE" | "FAN" | "ROWS";

/**
 * Sektory według liczebności grup (rozdz. 18.4): dla każdej grupy zwarty sektor z dokładnie
 * tyloma miejscami, ile osób do niej przypisano. Przejścia zajmują przestrzeń, nie są miejscami.
 * W hemicyklu i wachlarzu sektory dzielą przejścia promieniowe, na zewnętrznych łukach jest więcej osób.
 */
export function buildSectors(counts: number[], rows: number, kind: SectorKind, aisle: 0 | 1 | 2, desks: boolean): PlanItem[] {
  const straight = kind === "ROWS", fan = kind === "FAN", groups = counts.length, total = counts.reduce((s, n) => s + n, 0);
  if (!total || rows < 1) return [];
  // Promienie i szerokość rosną z liczbą miejsc: mały skład nie rozjeżdża się na całą salę.
  const maxR = fan ? Math.min(705, Math.max(420, Math.sqrt(total) * 102)) : Math.min(500, Math.max(260, Math.sqrt(total) * 72));
  const minR = fan ? maxR * 0.525 : Math.max(maxR * 0.45, Math.min(235, rows * 36));
  const rr = Array.from({ length: rows }, (_, j) => (rows === 1 ? maxR : minR + ((maxR - minR) * j) / (rows - 1)));
  const angle = fan ? 0.865 : 1.55, span = straight ? Math.min(1080, Math.max(320, (total / rows) * 78)) : angle * 2;
  const gap = Math.min((span * 0.48) / Math.max(1, groups - 1), [0.034, 0.061, 0.092][aisle] * span * Math.min(1, Math.sqrt(54 / total)));
  const available = span - gap * (groups - 1);
  const weights = rr.map((r) => (straight ? 1 : r));
  const distribution = counts.map((n) => {
    const numbers = rr.map(() => 0);
    for (let k = 0; k < n; k++) {
      let best = 0;
      for (let j = 1; j < rows; j++) if (weights[j] / (numbers[j] + 0.5) >= weights[best] / (numbers[best] + 0.5)) best = j;
      numbers[best]++;
    }
    return numbers;
  });
  const sizes = distribution.map((ns) => Math.max(...ns.map((n, j) => n / weights[j])));
  const sum = sizes.reduce((a, b) => a + b, 0) || 1;
  let start = -span / 2;
  const points: PlanItem[] = [], tables: PlanItem[] = [];
  const rowStep = straight ? Math.min(100, 560 / Math.max(1, rows - 1)) : rows === 1 ? 90 : (maxR - minR) / (rows - 1);
  counts.forEach((n, g) => {
    const wedge = (available * sizes[g]) / sum;
    distribution[g].forEach((num, j) => {
      const r = rr[j];
      for (let k = 0; k < num; k++) {
        const t = start + (wedge * (k + 0.5)) / num;
        const x = straight ? t : r * Math.sin(t), y = straight ? (j - (rows - 1) / 2) * rowStep : (fan ? 483 : 252) - r * Math.cos(t);
        const dist = Math.min(rowStep, ((straight ? 1 : r) * wedge) / num);
        points.push({ id: newItemId(), k: "seat", x, y, w: 0, h: 0, a: straight ? 0 : (t * 180) / Math.PI, sector: g });
        if (desks) {
          const offset = Math.min(40, dist * 0.44);
          tables.push({
            id: newItemId(), k: "desk",
            x: straight ? x : x - Math.sin(t) * offset, y: straight ? y - offset : y + Math.cos(t) * offset,
            w: Math.min(56, dist * 0.68), h: Math.min(10, dist * 0.12), a: straight ? 0 : (t * 180) / Math.PI,
          });
        }
      }
    });
    start += wedge + gap;
  });
  return points.concat(tables);
}

/** Szuka liczby rzędów najbliższej żądanej, przy której układ mieści się bez kolizji. */
export function fitSectors(counts: number[], desiredRows: number, kind: SectorKind, aisle: 0 | 1 | 2, desks: boolean): { items: PlanItem[]; rows: number } | null {
  const total = counts.reduce((s, n) => s + n, 0);
  if (!total || total > LIMITS.maxSeats) return null;
  const desired = Math.max(1, Math.min(desiredRows, Math.max(...counts)));
  const candidates = Array.from({ length: Math.min(total, 18) }, (_, i) => i + 1).sort((a, b) => Math.abs(a - desired) - Math.abs(b - desired));
  for (const r of candidates) {
    const next = buildSectors(counts, r, kind, aisle, desks);
    if (!sanitizeItems(next)) continue;
    if (checkPlan(next).collisions.length) continue;
    return { items: next, rows: r };
  }
  return null;
}

// ─── Rozmieszczenie uczestników ──────────────────────────────────────────

export interface SeatAssignments {
  seats: Record<string, string>; // seatId -> userId
  locked: string[];
  blocked: string[];
}

export function readAssignments(raw: unknown): SeatAssignments {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<SeatAssignments>;
  const seats: Record<string, string> = {};
  const used = new Set<string>();
  for (const [k, v] of Object.entries(r.seats ?? {})) {
    if (typeof v === "string" && !used.has(v)) { seats[k] = v; used.add(v); }
  }
  const arr = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : []);
  return { seats, locked: arr(r.locked), blocked: arr(r.blocked) };
}

/** Kolejność miejsc „od lewej do prawej” (dla łuków wg kąta od środka, w rzędach wg x). */
export function seatOrder(items: PlanItem[]): PlanItem[] {
  const seats = seatsOf(items).filter((s) => !s.noVote);
  if (!seats.length) return [];
  if (seats.every((s) => Number.isInteger(s.sector))) {
    return [...seats].sort((a, b) => a.sector! - b.sector! || a.x - b.x || a.y - b.y);
  }
  const xs = seats.map((s) => s.x), ys = seats.map((s) => s.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = Math.max(...ys) + 200;
  return [...seats].sort((a, b) => Math.atan2(a.x - cx, cy - a.y) - Math.atan2(b.x - cx, cy - b.y) || a.y - b.y);
}

export interface Person { userId: string; groupId: string | null; sortKey: string; listOrder: number }

/**
 * Automatyczne rozmieszczenie. Zachowuje zablokowane przypisania i miejsca zablokowane (wolne).
 * BY_GROUP: grupy w podanej kolejności, sąsiadujące miejsca; niezrzeszeni na końcu.
 * Przy układzie z sektorami: kolejne sektory dla kolejnych grup.
 */
export function autoAssign(
  items: PlanItem[], people: Person[], current: SeatAssignments,
  mode: "BY_GROUP" | "ALPHA" | "LIST" | "FILL", groupOrder: (string | null)[] = [],
): SeatAssignments {
  const seats: Record<string, string> = {};
  const locked = new Set(current.locked), blocked = new Set(current.blocked);
  const seatIds = new Set(seatsOf(items).map((s) => s.id));
  const placed = new Set<string>();
  const peopleIds = new Set(people.map((p) => p.userId));
  for (const [sid, uid] of Object.entries(current.seats)) {
    if (!seatIds.has(sid) || !peopleIds.has(uid)) continue;
    if (locked.has(sid) || mode === "FILL") { seats[sid] = uid; placed.add(uid); }
  }
  const free = seatOrder(items).filter((s) => !blocked.has(s.id) && !seats[s.id]);
  let queue = people.filter((p) => !placed.has(p.userId));
  if (mode === "ALPHA") queue.sort((a, b) => a.sortKey.localeCompare(b.sortKey, "pl"));
  else if (mode === "LIST" || mode === "FILL") queue.sort((a, b) => a.listOrder - b.listOrder);
  else {
    const rank = (g: string | null) => { const i = groupOrder.indexOf(g); return i < 0 ? groupOrder.length + (g === null ? 1 : 0) : i; };
    queue.sort((a, b) => rank(a.groupId) - rank(b.groupId) || a.sortKey.localeCompare(b.sortKey, "pl"));
    // Układ z sektorami: grupa g trafia do sektora g, jeśli liczebność się zgadza.
    const sectored = free.length > 0 && free.every((s) => Number.isInteger(s.sector));
    if (sectored) {
      const bySector = new Map<number, PlanItem[]>();
      for (const s of free) { const l = bySector.get(s.sector!) ?? []; l.push(s); bySector.set(s.sector!, l); }
      const order = groupOrder.length ? groupOrder : [...new Set(queue.map((p) => p.groupId))];
      const rest: Person[] = [];
      order.forEach((g, i) => {
        const members = queue.filter((p) => p.groupId === g);
        const sec = bySector.get(i) ?? [];
        members.forEach((p, j) => { if (sec[j]) { seats[sec[j].id] = p.userId; placed.add(p.userId); } else rest.push(p); });
      });
      queue = queue.filter((p) => !placed.has(p.userId));
      const left = free.filter((s) => !seats[s.id]);
      queue.forEach((p, i) => { if (left[i]) seats[left[i].id] = p.userId; });
      return { seats, locked: [...locked].filter((s) => seats[s]), blocked: [...blocked] };
    }
  }
  queue.forEach((p, i) => { if (free[i]) seats[free[i].id] = p.userId; });
  return { seats, locked: [...locked].filter((s) => seats[s]), blocked: [...blocked] };
}

// ─── Stany miejsc na ekranie ─────────────────────────────────────────────

/**
 * Stan miejsca na ekranie sali (rozdz. 18.5). Ekran dostaje wyłącznie stan dozwolony przez
 * ustawienia, bez identyfikatorów osób:
 *   YES/NO/ABSTAIN - przyjęty głos (tylko przy widocznych odpowiedziach),
 *   CAST - głos oddany (neutralnie), NOT_CAST - obecny uprawniony bez przyjętego głosu,
 *   ABSENT - formalnie nieobecny, EXCLUDED - wyłączony z głosowania,
 *   PRESENT - uprawniony obecny (gdy wolno pokazać tylko postęp zbiorczy),
 *   EMPTY - miejsce bez osoby, OUTSIDE - osoba spoza głosującego organu / bez prawa głosu.
 */
export type SeatState = "YES" | "NO" | "ABSTAIN" | "CAST" | "NOT_CAST" | "ABSENT" | "EXCLUDED" | "PRESENT" | "EMPTY" | "OUTSIDE";

export const SEAT_STATE_LABEL: Record<SeatState, string> = {
  YES: "Za", NO: "Przeciw", ABSTAIN: "Wstrzymało się", CAST: "Głos oddany", NOT_CAST: "Głos nieoddany",
  ABSENT: "Nieobecny", EXCLUDED: "Wykluczony", PRESENT: "Obecny", EMPTY: "Miejsce wolne", OUTSIDE: "Bez prawa głosu",
};

/** Kolory jak w prezentacji; trzy odcienie szarości od jasnego: nieoddany, nieobecny, wykluczony. */
export const SEAT_STATE_COLOR: Record<SeatState, string> = {
  YES: "#1F7A3A", NO: "#C8102E", ABSTAIN: "#B8860B", CAST: "#1B4FB7",
  NOT_CAST: "#C9CED6", ABSENT: "#8A909C", EXCLUDED: "#454A54",
  PRESENT: "#C9CED6", EMPTY: "#FFFFFF", OUTSIDE: "#EEF0F3",
};

export type PlanDetail = "CHOICES" | "PARTICIPATION" | "PRESENCE";

export interface RosterEntry { userId: string | null; hasVotingRight: boolean; present: boolean; excludedFromVote: boolean }

export function seatStates(
  seatIds: string[], assignment: Record<string, string>, roster: RosterEntry[],
  ballots: Map<string, string | null>, detail: PlanDetail,
): SeatState[] {
  const byUser = new Map(roster.filter((r) => r.userId).map((r) => [r.userId as string, r]));
  return seatIds.map((sid) => {
    const uid = assignment[sid];
    if (!uid) return "EMPTY";
    const r = byUser.get(uid);
    if (!r) return "OUTSIDE";
    if (r.excludedFromVote) return "EXCLUDED";
    if (!r.hasVotingRight) return "OUTSIDE";
    if (!r.present && !ballots.has(uid)) return "ABSENT";
    if (detail === "PRESENCE") return "PRESENT";
    if (!ballots.has(uid)) return "NOT_CAST";
    if (detail === "PARTICIPATION") return "CAST";
    const c = ballots.get(uid);
    return c === "YES" ? "YES" : c === "NO" ? "NO" : c === "ABSTAIN" ? "ABSTAIN" : "CAST";
  });
}
