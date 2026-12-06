const fs = require('fs');
const path = require('path');
const { normalizeSearch, buildItemIndex, searchItems, exactItem, compactItemList } = require('../item-search.js');

const index = buildItemIndex([
  ['ash_prime_set', 'Ash Prime Set'],
  ['ash_prime_systems_blueprint', 'Ash Prime Systems Blueprint'],
  ['ash_prime_blueprint', 'Ash Prime Blueprint'],
  ['smoke_shadow', 'Smoke Shadow'],
  ['flash_accelerant', 'Flash Accelerant'],
  ['primed_flow', 'Primed Flow'],
  ['flow', 'Flow'],
  ['mags_bobble_head', "Mag's Bobble Head"],
  ['overflow_guard', 'Overflow Guard'],
]);
const names = (q, max) => searchItems(index, q, max).map(i => i.name);

describe('normalizeSearch', () => {
  test('ignores case, accents, apostrophes and extra spaces', () => {
    expect(normalizeSearch("  Mag's   ÉLAN-prime ")).toBe('mags elan prime');
    expect(normalizeSearch(null)).toBe('');
  });
});

describe('buildItemIndex', () => {
  test('skips malformed entries', () => {
    expect(buildItemIndex([['a', 'A'], ['b'], null, 'x', [1, 'One'], ['', 'Empty']])).toEqual([{ slug: 'a', name: 'A', key: 'a' }]);
    expect(buildItemIndex(undefined)).toEqual([]);
    expect(buildItemIndex({ data: [] })).toEqual([]);
  });
});

describe('searchItems', () => {
  test('needs at least 2 characters', () => {
    expect(names('a')).toEqual([]);
    expect(names('  ')).toEqual([]);
  });

  test('names starting with the query come first, then word starts, then contains', () => {
    expect(names('flow')).toEqual(['Flow', 'Primed Flow', 'Overflow Guard']);
    expect(names('ash')).toEqual(['Ash Prime Set', 'Ash Prime Blueprint', 'Ash Prime Systems Blueprint', 'Flash Accelerant']);
  });

  test('matches the words of the query in any order, after direct matches', () => {
    expect(names('ash sys')).toEqual(['Ash Prime Systems Blueprint']);
    expect(names('prime ash')).toEqual(['Ash Prime Set', 'Ash Prime Blueprint', 'Ash Prime Systems Blueprint']);
  });

  test('ignores case and apostrophes', () => {
    expect(names('MAGS BOB')).toEqual(["Mag's Bobble Head"]);
    expect(names("mag's")).toEqual(["Mag's Bobble Head"]);
  });

  test('returns at most max results, 12 by default', () => {
    const many = buildItemIndex(Array.from({ length: 30 }, (_, i) => [`item_${i}`, `Item ${String(i).padStart(2, '0')}`]));
    expect(searchItems(many, 'item')).toHaveLength(12);
    expect(searchItems(many, 'item', 3).map(i => i.name)).toEqual(['Item 00', 'Item 01', 'Item 02']);
  });

  test('no match returns an empty list', () => {
    expect(names('zzzz')).toEqual([]);
  });
});

describe('exactItem', () => {
  test('finds an item by full name or slug', () => {
    expect(exactItem(index, 'primed flow').slug).toBe('primed_flow');
    expect(exactItem(index, 'Mags Bobble Head').slug).toBe('mags_bobble_head');
    expect(exactItem(index, 'ash_prime_set').slug).toBe('ash_prime_set');
  });

  test('returns null for partial or empty input', () => {
    expect(exactItem(index, 'primed')).toBeNull();
    expect(exactItem(index, '')).toBeNull();
  });
});

describe('compactItemList', () => {
  const api = [
    { slug: 'b_item', i18n: { en: { name: 'B Item', icon: 'x.png' } } },
    { slug: 'a_item', i18n: { en: { name: 'A Item' } } },
    { slug: 'no_name', i18n: {} },
    { i18n: { en: { name: 'No Slug' } } },
  ];

  test('keeps slug and English name, sorted by slug', () => {
    expect(compactItemList(api, 2)).toEqual([['a_item', 'A Item'], ['b_item', 'B Item']]);
  });

  test('rejects payloads that are not the full list', () => {
    expect(compactItemList(api)).toBeNull();
    expect(compactItemList([], 0)).toEqual([]);
    expect(compactItemList({ error: 'nope' })).toBeNull();
  });
});

describe('bundled items-data.json', () => {
  const pairs = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'items-data.json'), 'utf8'));

  test('is a full list of [slug, name] pairs with unique slugs', () => {
    expect(pairs.length).toBeGreaterThan(3000);
    expect(buildItemIndex(pairs)).toHaveLength(pairs.length);
    expect(new Set(pairs.map(p => p[0])).size).toBe(pairs.length);
  });

  test('is shipped in both release ZIPs and loaded by the panel', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
    expect(workflow.match(/items-data\.json/g)).toHaveLength(2);
    expect(workflow.match(/item-search\.js/g)).toHaveLength(2);
    expect(fs.readFileSync(path.join(__dirname, '..', 'panel.html'), 'utf8')).toContain('<script src="item-search.js">');
  });
});
