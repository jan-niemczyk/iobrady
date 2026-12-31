import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/booth";
import { audit } from "@/lib/audit";
import type { Prisma } from "@prisma/client";
import { FEATURES, featureDef, type FeatureDef, type FeatureKey, type FeatureMap } from "@/lib/featureCatalog";

/**
 * Dostępność modułów i opcji globalnych - jedno miejsce sprawdzania po stronie serwera
 * (docs/MODULY.md). Funkcje CORE nie przechodzą przez ten moduł.
 *
 *   await requireFeature("info");                 // 403, gdy wyłączone
 *   if (await isEnabled("dispatch")) { ... }       // warunek
 *   const f = await getFeatures();                 // mapa dla interfejsu
 */

type Db = Prisma.TransactionClient | typeof prisma;

/** Trwające procedury, które odkładają wyłączenie (np. otwarte głosowanie komisji). */
const ACTIVE_USE: Partial<Record<FeatureKey, (db: Db) => Promise<number>>> = {
  jointCommittees: (db) => db.vote.count({ where: { status: "OPEN", NOT: { orgUnitIds: { isEmpty: true } } } }),
  deputies: (db) => db.vote.count({ where: { status: "OPEN", roster: { some: { seatRole: { not: null } } } } }),
  elections: (db) => db.vote.count({ where: { status: "OPEN", series: { kind: "ELECTION" } } }),
  voteBlocks: (db) => db.vote.count({ where: { status: "OPEN", series: { kind: "SERIES" } } }),
  booth: (db) => db.vote.count({ where: { status: "OPEN", boothMode: true } }),
  votePin: (db) => db.vote.count({ where: { status: "OPEN", pinRequired: true } }),
  packageVotes: (db) => db.vote.count({ where: { status: "OPEN", type: "PACKAGE" } }),
  polls: (db) => db.vote.count({ where: { status: "OPEN", pollMode: true } }),
  weightedVotes: (db) => db.vote.count({ where: { status: "OPEN", weighted: true } }),
  splitVoting: (db) => db.vote.count({ where: { status: "OPEN", splitVoting: true } }),
};

let cache: { at: number; map: FeatureMap; pending: FeatureKey[] } | null = null;
const TTL_MS = 1000;
export const invalidateFeatures = () => { cache = null; };

/**
 * Stan początkowy (raz): aktualizacja zachowuje funkcje działające dotąd bez przełącznika i jawne
 * wyłączenia (dawne kolumny Settings), nowa instalacja startuje z prostym profilem (wszystko wyłączone).
 * Wywoływane z scripts/post-migrate.ts oraz leniwie przy pierwszym odczycie.
 */
export async function seedFeatures(db: typeof prisma = prisma): Promise<"upgrade" | "fresh" | null> {
  const s = await db.settings.findUnique({ where: { id: "singleton" } });
  if (s?.featuresSeededAt) return null;
  const upgrade = !!s?.setupComplete || (await db.meeting.count()) > 0;
  const result = await db.$transaction(async (tx) => {
    // Zajęcie: równoległe wywołanie nie zapisze drugi raz.
    if (s) {
      const claimed = await tx.settings.updateMany({ where: { id: "singleton", featuresSeededAt: null }, data: { featuresSeededAt: new Date() } });
      if (claimed.count === 0) return null;
    } else {
      await tx.settings.create({ data: { id: "singleton", featuresSeededAt: new Date() } });
    }
    if (upgrade) {
      for (const f of FEATURES as readonly FeatureDef[]) {
        if (f.status !== "active") continue;
        const d = f.upgradeDefault;
        const enabled = d === true ? true : typeof d === "string" ? (s as Record<string, unknown> | null)?.[d.slice(7)] === true : false;
        await tx.featureToggle.upsert({ where: { key: f.key }, create: { key: f.key, enabled }, update: {} });
      }
    }
    return upgrade ? "upgrade" as const : "fresh" as const;
  });
  invalidateFeatures();
  return result;
}

async function load(): Promise<{ map: FeatureMap; pending: FeatureKey[] }> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache;
  const settings = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { featuresSeededAt: true } });
  if (!settings?.featuresSeededAt) await seedFeatures();
  let rows = await prisma.featureToggle.findMany();
  // Odłożone wyłączenia: stosowane, gdy procedura bezpiecznie się zakończyła.
  for (const r of rows.filter((x) => x.pendingDisable)) {
    const check = ACTIVE_USE[r.key as FeatureKey];
    if (check && (await check(prisma)) > 0) continue;
    const done = await prisma.featureToggle.updateMany({ where: { key: r.key, pendingDisable: true }, data: { enabled: false, pendingDisable: false } });
    if (done.count) await audit({ action: "FEATURE_CHANGED", description: `Wyłączono po zakończeniu procedury: ${featureDef(r.key as FeatureKey)?.name ?? r.key}`, metadata: { key: r.key, enabled: false, deferred: true } });
    rows = await prisma.featureToggle.findMany();
  }
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const map = {} as FeatureMap;
  for (const f of FEATURES as readonly FeatureDef[]) map[f.key as FeatureKey] = f.status === "active" && byKey.get(f.key)?.enabled === true;
  const pending = rows.filter((r) => r.pendingDisable).map((r) => r.key as FeatureKey);
  cache = { at: Date.now(), map, pending };
  return cache;
}

export async function getFeatures(): Promise<FeatureMap> { return (await load()).map; }
export async function pendingDisables(): Promise<FeatureKey[]> { return (await load()).pending; }
export async function isEnabled(key: FeatureKey): Promise<boolean> { return (await getFeatures())[key]; }

/** 403, gdy którakolwiek z funkcji jest wyłączona (czynność łącząca dwa moduły wymaga obu). */
export async function requireFeature(...keys: FeatureKey[]) {
  const f = await getFeatures();
  const off = keys.find((k) => !f[k]);
  if (off) throw new HttpError(403, `Funkcja „${featureDef(off).name}” jest wyłączona.`);
}

/**
 * Zmiana przełącznika. Wyłączenie przy trwającej procedurze jest odkładane (pendingDisable)
 * i stosowane automatycznie po jej zakończeniu. Ponowne włączenie nie powtarza wysyłek ani publikacji
 * (stan tych czynności jest zapisany w ich danych).
 */
export async function setFeature(key: FeatureKey, enabled: boolean, userId: string): Promise<{ enabled: boolean; pendingDisable: boolean; activeCount: number }> {
  const def = featureDef(key);
  if (def.status !== "active") throw new HttpError(400, "Ta funkcja nie jest jeszcze dostępna.");
  await load();
  const active = !enabled && ACTIVE_USE[key] ? await ACTIVE_USE[key]!(prisma) : 0;
  const data = enabled ? { enabled: true, pendingDisable: false } : active > 0 ? { enabled: true, pendingDisable: true } : { enabled: false, pendingDisable: false };
  await prisma.featureToggle.upsert({ where: { key }, create: { key, ...data, updatedById: userId }, update: { ...data, updatedById: userId } });
  await audit({
    action: "FEATURE_CHANGED",
    description: `${def.kind === "MODULE" ? "Moduł" : "Opcja"} „${def.name}”: ${enabled ? "włączono" : active > 0 ? "wyłączenie po zakończeniu trwającej procedury" : "wyłączono"}`,
    userId, metadata: { key, enabled, deferred: active > 0 },
  });
  invalidateFeatures();
  return { enabled: data.enabled, pendingDisable: data.pendingDisable, activeCount: active };
}

/**
 * Blokada trasy API modułu (pierwsza instrukcja obsługi): odpowiedź 403 albo null.
 * operatorRead - operator zachowuje odczyt (GET) danych wyłączonego modułu (dawne sprawy, raporty).
 *
 *   export async function POST(req: Request) {
 *     const gate = await featureGate("POST", "info"); if (gate) return gate;
 */
export async function featureGate(method: string, key: FeatureKey | FeatureKey[], opts: { operatorRead?: boolean } = {}): Promise<Response | null> {
  const keys = Array.isArray(key) ? key : [key];
  const f = await getFeatures();
  const off = keys.find((k) => !f[k]);
  if (!off) return null;
  if (opts.operatorRead && method === "GET") {
    const { auth } = await import("@/lib/auth");
    const session = await auth();
    if (session?.user.role === "OPERATOR") return null;
  }
  return Response.json({ error: `Funkcja „${featureDef(off).name}” jest wyłączona.` }, { status: 403 });
}
