/* WFM Tracker — item search (panel autocomplete) */

/* Lowercase, no accents or apostrophes, single spaces: "Mag's Élan" → "mags elan". */
function normalizeSearch(text) {
  return String(text ?? '').toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/* [[slug, name], ...] → [{ slug, name, key }] with the normalized name as key. */
function buildItemIndex(pairs) {
  const index = [];
  for (const pair of Array.isArray(pairs) ? pairs : []) {
    const [slug, name] = Array.isArray(pair) ? pair : [];
    if (typeof slug !== 'string' || typeof name !== 'string' || !slug || !name) continue;
    index.push({ slug, name, key: normalizeSearch(name) });
  }
  return index;
}

/* Best matches for what the user typed, at most `max`. Order: name starts
   with the query, then a word of the name starts with it, then contains it,
   then contains every word of it in any order. Shorter names first in a tie. */
function searchItems(index, query, max = 12) {
  const q = normalizeSearch(query);
  if (q.length < 2) return [];
  const words = q.split(' ');
  const hits = [];
  for (const item of index) {
    const at = item.key.indexOf(q);
    let tier;
    if (at === 0) tier = 0;
    else if (at > 0) tier = item.key[at - 1] === ' ' ? 1 : 2;
    else if (words.length > 1 && words.every(w => item.key.includes(w))) tier = 3;
    else continue;
    hits.push({ item, tier });
  }
  hits.sort((a, b) => a.tier - b.tier
    || a.item.key.length - b.item.key.length
    || (a.item.key < b.item.key ? -1 : a.item.key > b.item.key ? 1 : 0));
  return hits.slice(0, max).map(h => h.item);
}

/* The item an Enter key should open: the typed name or slug when it is an
   exact item, otherwise the first suggestion (null when there is none). */
function exactItem(index, query) {
  const q = normalizeSearch(query);
  if (!q) return null;
  const slug = q.replace(/ /g, '_');
  return index.find(i => i.key === q) ?? index.find(i => i.slug === slug) ?? null;
}

/* /v2/items payload → sorted [[slug, English name], ...]; null when the
   payload does not look like the full item list. */
function compactItemList(data, minItems = 1000) {
  if (!Array.isArray(data)) return null;
  const pairs = [];
  for (const item of data) {
    const name = item?.i18n?.en?.name;
    if (typeof item?.slug === 'string' && item.slug && typeof name === 'string' && name) pairs.push([item.slug, name]);
  }
  if (pairs.length < minItems) return null;
  return pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

if (typeof module !== 'undefined') {
  module.exports = { normalizeSearch, buildItemIndex, searchItems, exactItem, compactItemList };
}
