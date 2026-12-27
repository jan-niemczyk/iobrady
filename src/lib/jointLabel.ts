// Dyskusja łączna (rozdz. 8): funkcje bez dostępu do bazy (także dla klienta).

/**
 * Punkt w dyskusji łącznej: discussionLeadId wskazuje pierwszy punkt grupy (także w nim samym).
 * Lista wspólna ma jointLeadId = id pierwszego punktu; osobna dyskusja w punkcie - własna lista
 * (agendaItemId), również gdy punkt należy do grupy.
 */
export interface DiscussionItem { id: string; discussionLeadId?: string | null; separateDiscussion?: boolean | null }

/** Warunek (unikalny) listy mówców prowadzonej dla punktu. */
export function listWhere(item: DiscussionItem): { jointLeadId: string } | { agendaItemId: string } {
  return item.discussionLeadId && !item.separateDiscussion ? { jointLeadId: item.discussionLeadId } : { agendaItemId: item.id };
}

/** Klucz dyskusji (dwa punkty z tym samym kluczem prowadzą tę samą dyskusję). */
export function discussionKey(item: DiscussionItem): string {
  const w = listWhere(item);
  return "jointLeadId" in w ? `j:${w.jointLeadId}` : `i:${w.agendaItemId}`;
}

/** Czy lista należy do dyskusji punktu. */
export function listMatches(list: { agendaItemId?: string | null; jointLeadId?: string | null }, item: DiscussionItem): boolean {
  const w = listWhere(item);
  return "jointLeadId" in w ? list.jointLeadId === w.jointLeadId : list.agendaItemId === w.agendaItemId;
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
    if (members.length < 2) continue;
    const all = [...members].sort((a, b) => a.order - b.order);
    out.push({ leadId, items: all, label: jointLabel(all.filter((i) => !i.unnumbered).map((i) => i.number)) });
  }
  return out.sort((a, b) => a.items[0].order - b.items[0].order);
}

/** Grupa, do której należy punkt (null - punkt bez dyskusji łącznej). */
export function groupOfItem(groups: JointGroup[], itemId: string | null | undefined): JointGroup | null {
  if (!itemId) return null;
  return groups.find((g) => g.items.some((i) => i.id === itemId)) ?? null;
}
