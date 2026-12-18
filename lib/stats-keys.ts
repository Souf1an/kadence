// React keys for the Top dishes list (Sales motion, step 2). A key must follow the dish when the list is re-sorted
// by a range change, and two dishes must never share one: the menu item id when there is one, else the (copied) name
// of a removed dish; a repeat of the same base gets "~2", "~3"... so even equal names stay unique.
export function dishKeys(dishes: readonly { id: string | null; name: string }[]): string[] {
  const seen = new Set<string>();
  return dishes.map((d) => {
    const base = d.id ? `id:${d.id}` : `name:${d.name}`;
    let key = base;
    for (let n = 2; seen.has(key); n++) key = `${base}~${n}`;
    seen.add(key);
    return key;
  });
}
