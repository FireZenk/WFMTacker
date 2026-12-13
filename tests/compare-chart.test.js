const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const context = vm.createContext({ VaultUtils: {}, MarketAPI: {} });
vm.runInContext(source('shared.js'), context);
vm.runInContext(source('compare-chart.js') + `
  globalThis.api = { comparablePoints, buildCompareChart, buildCompareStats };`, context);
const { comparablePoints, buildCompareChart, buildCompareStats } = context.api;

const day = (n, avg_price) => ({ datetime: `2026-11-${String(n).padStart(2, '0')}T00:00:00Z`, avg_price });
const paths = svg => [...svg.matchAll(/<path d="([^"]+)" class="([^"]+)"/g)].map(m => ({ d: m[1], cls: m[2] }));
const xs = d => [...d.matchAll(/[ML]([\d.]+),/g)].map(m => +m[1]);

describe('comparablePoints', () => {
  test('sorts by date and drops points without a date or price', () => {
    const out = comparablePoints([day(3, 30), { avg_price: 5 }, day(1, 10), day(2, 0)]);
    expect(Array.from(out, p => p.price)).toEqual([10, 30]);
  });

  test('falls back to the weighted average', () => {
    expect(comparablePoints([{ datetime: day(1).datetime, wa_price: 12 }])[0].price).toBe(12);
  });
});

describe('buildCompareChart', () => {
  test('draws one line per item with distinct classes', () => {
    const lines = paths(buildCompareChart(
      { name: 'A', points: [day(1, 10), day(5, 20)] },
      { name: 'B', points: [day(1, 100), day(5, 200)] }, 900, 200));
    expect(lines.map(l => l.cls)).toEqual(['wfm-ph-line', 'wfm-ph-line wfm-ph-line-compare']);
  });

  test('places points by date, not by position in the list', () => {
    const [a, b] = paths(buildCompareChart(
      { name: 'A', points: [day(1, 10), day(3, 10), day(5, 10)] },
      { name: 'B', points: [day(3, 10), day(5, 10)] }, 900, 200));
    expect(xs(b.d)).toEqual(xs(a.d).slice(1));
  });

  test('shows a single point of one item as a visible dot', () => {
    const svg = buildCompareChart(
      { name: 'A', points: [day(1, 10), day(5, 20)] },
      { name: 'B', points: [day(3, 15)] }, 900, 200);
    expect(paths(svg)).toHaveLength(1);
    expect(svg).toContain('wfm-ph-dot-single compare');
  });

  test('says so when there is not enough data', () => {
    expect(buildCompareChart({ name: 'A', points: [] }, { name: 'B', points: [] }, 900, 200))
      .toContain('Not enough data');
  });

  test('escapes item names', () => {
    const svg = buildCompareChart(
      { name: '<img>', points: [day(1, 10), day(2, 20)] },
      { name: 'B', points: [] }, 900, 200);
    expect(svg).not.toContain('<img>');
  });
});

describe('buildCompareStats', () => {
  test('lists min, average, max and median of both items', () => {
    const html = buildCompareStats(
      { name: 'A', latest: { min_price: 1, avg_price: 2, max_price: 3, median: 4 } },
      { name: 'B', latest: { min_price: 5, wa_price: 6, max_price: 7 } });
    const cells = [...html.matchAll(/<td>([^<]*)<\/td>/g)].map(m => m[1]);
    expect(cells).toEqual(['1p', '2p', '3p', '4p', '5p', '6p', '7p', '—']);
  });
});

describe('overlapping and hourly data', () => {
  test('the dot on top also names the price under it', () => {
    const svg = buildCompareChart(
      { name: 'A', points: [day(1, 10), day(5, 100)] },
      { name: 'B', points: [day(1, 10), day(5, 20)] }, 900, 200);
    expect(svg.match(/data-other="[^"]*"/g)).toEqual(['data-other="A: 10p"']);
  });

  test('marks figures taken from 48-hour data', () => {
    const html = buildCompareStats({ name: 'A', latest: {} }, { name: 'B', latest: {}, hourly: true });
    expect(html.match(/48h data/g)).toHaveLength(1);
  });
});
