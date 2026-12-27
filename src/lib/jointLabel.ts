// Dyskusja łączna (rozdz. 8): funkcje bez dostępu do bazy (także dla klienta).

/** Punkt, którego lista mówców obsługuje dyskusję tego punktu (prowadzący dyskusji łącznej albo on sam). */
export function discussionItemId(item: { id: string; discussionLeadId?: string | null }): string {
  return item.discussionLeadId ?? item.id;
}

/**
 * Oznaczenie dyskusji łącznej: "Pkt 1, 2, 3 i 5 porz. obrad" (numery w kolejności porządku,
 * przecinki, "i" przed ostatnim). Punkty bez numeru pomijane w wyliczeniu.
 */
export function jointLabel(numbers: string[]): string {
  const n = numbers.filter((x) => x && x.trim());
  if (n.length === 0) return "Dyskusja łączna";
  const list = n.length === 1 ? n[0] : `${n.slice(0, -1).join(", ")} i ${n[n.length - 1]}`;
  return `Pkt ${list} porz. obrad`;
}

export interface JointGroup {
  leadId: string;
  items: { id: string; number: string; title: string; order: number; unnumbered: boolean }[];
  label: string;
}

export function groupsOf(items: { id: string; number: string; title: string; order: number; unnumbered: boolean; discussionLeadId: string | null }[]): JointGroup[] {
  const byLead = new Map<string, JointGroup["items"]>();
  for (const it of items) {
    if (!it.discussionLeadId) continue;
    const arr = byLead.get(it.discussionLeadId) ?? [];
    arr.push(it); byLead.set(it.discussionLeadId, arr);
  }
  const out: JointGroup[] = [];
  for (const [leadId, members] of byLead) {
    const lead = items.find((i) => i.id === leadId);
    if (!lead) continue;
    const all = [lead, ...members].sort((a, b) => a.order - b.order);
    out.push({ leadId, items: all, label: jointLabel(all.filter((i) => !i.unnumbered).map((i) => i.number)) });
  }
  return out;
}

/** Grupa, do której należy punkt (null - punkt bez dyskusji łącznej). */
export function groupOfItem(groups: JointGroup[], itemId: string | null | undefined): JointGroup | null {
  if (!itemId) return null;
  return groups.find((g) => g.items.some((i) => i.id === itemId)) ?? null;
}
