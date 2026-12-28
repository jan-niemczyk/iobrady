/**
 * Kolejność porządku obrad (rozdz. 7): punkt zwykły przenoszony jest razem ze swoimi podpunktami
 * (blok), podpunkt w obrębie swojego punktu. Funkcje czyste - używane w API i w podglądzie.
 */
export type OrderItem = { id: string; isSubItem?: boolean };

/** Bloki: punkt zwykły z następującymi podpunktami; podpunkt na początku (bez rodzica) to osobny blok. */
export function blocks<T extends OrderItem>(items: T[]): T[][] {
  const out: T[][] = [];
  for (const it of items) {
    if (it.isSubItem && out.length && !(out[out.length - 1][0].isSubItem)) out[out.length - 1].push(it);
    else out.push([it]);
  }
  return out;
}

/** Ids przenoszone razem z punktem: blok punktu zwykłego albo sam podpunkt. */
export function unitOf<T extends OrderItem>(items: T[], id: string): T[] {
  const it = items.find((x) => x.id === id);
  if (!it) return [];
  if (it.isSubItem) return [it];
  return blocks(items).find((b) => b[0].id === id) ?? [it];
}

/** Przeniesienie w górę/dół: punkt zwykły o jeden blok, podpunkt w obrębie swojego punktu. */
export function moveStep<T extends OrderItem>(items: T[], id: string, dir: -1 | 1): T[] {
  const it = items.find((x) => x.id === id);
  if (!it) return items;
  if (it.isSubItem) {
    const b = blocks(items).find((bl) => bl.some((x) => x.id === id))!;
    const i = b.findIndex((x) => x.id === id), j = i + dir;
    if (j < 1 || j >= b.length) return items;
    const nb = [...b]; [nb[i], nb[j]] = [nb[j], nb[i]];
    return blocks(items).flatMap((bl) => (bl === b ? nb : bl));
  }
  const bl = blocks(items);
  const i = bl.findIndex((b) => b[0].id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= bl.length) return items;
  [bl[i], bl[j]] = [bl[j], bl[i]];
  return bl.flat();
}

/**
 * Przeniesienie wskazanych punktów (z ich podpunktami) za punkt afterId (null = na początek).
 * Gdy afterId należy do przenoszonych, kolejność się nie zmienia. Podpunkty przeniesione za punkt
 * zwykły stają się jego podpunktami - wywołujący decyduje, czy na to pozwolić (canPlace).
 */
export function moveTo<T extends OrderItem>(items: T[], ids: string[], afterId: string | null): T[] {
  const moving = new Set<string>();
  for (const id of ids) for (const x of unitOf(items, id)) moving.add(x.id);
  if (afterId && moving.has(afterId)) return items;
  const rest = items.filter((x) => !moving.has(x.id));
  const group = items.filter((x) => moving.has(x.id));
  let at = 0;
  if (afterId) {
    const target = rest.find((x) => x.id === afterId);
    if (!target) return items;
    // Za punktem zwykłym wstawiamy po całym jego bloku, chyba że przenosimy wyłącznie podpunkty.
    const onlySubs = group.every((x) => x.isSubItem);
    const unit = target.isSubItem || onlySubs ? [target] : unitOf(rest, afterId);
    at = rest.findIndex((x) => x.id === unit[unit.length - 1].id) + 1;
  }
  return [...rest.slice(0, at), ...group, ...rest.slice(at)];
}

/** Ta sama lista ids w innej kolejności (zatwierdzenie nowej kolejności). */
export function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return s.size === a.length && b.every((x) => s.has(x));
}
