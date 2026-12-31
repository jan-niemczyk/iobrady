import { getFeatures } from "@/lib/features";
import { featureDef, type FeatureKey } from "@/lib/featureCatalog";

/** Cechy głosowania wymagające opcji globalnej albo modułu (docs/MODULY.md). */
export interface VoteFeatureFields {
  type?: string | null;
  pollMode?: boolean | null;
  boothMode?: boolean | null;
  pinRequired?: boolean | null;
  scopeMode?: string | null;
  orgUnitIds?: string[] | null;
  weighted?: boolean | null;
  splitVoting?: boolean | null;
}

export function voteFeatureKeys(v: VoteFeatureFields): FeatureKey[] {
  const k: FeatureKey[] = [];
  if (v.type === "PACKAGE") k.push("packageVotes");
  if (v.pollMode) k.push("polls");
  if (v.boothMode) k.push("booth");
  if (v.pinRequired) k.push("votePin");
  if ((v.scopeMode && v.scopeMode !== "ALL") || (v.orgUnitIds?.length ?? 0) > 0) k.push("jointCommittees");
  if (v.weighted || v.splitVoting) k.push("weightedVotes");
  if (v.splitVoting) k.push("splitVoting");
  return k;
}

/** Komunikat, gdy głosowanie korzysta z wyłączonej funkcji; null - wszystko dostępne. */
export async function voteFeatureError(v: VoteFeatureFields): Promise<string | null> {
  const f = await getFeatures();
  const off = voteFeatureKeys(v).find((k) => !f[k]);
  return off ? `Funkcja „${featureDef(off).name}” jest wyłączona.` : null;
}

/** Wersja dla tras zwracających Response. */
export async function voteFeatureGate(v: VoteFeatureFields): Promise<Response | null> {
  const e = await voteFeatureError(v);
  return e ? Response.json({ error: e }, { status: 403 }) : null;
}
