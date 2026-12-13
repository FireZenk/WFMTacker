const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const tick = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };

// Just enough DOM: every id or selector is one node that remembers its listeners.
function fakeDocument() {
  const nodes = {};
  const node = () => {
    const children = {};
    const listeners = {};
    return {
      innerHTML: '', textContent: '', value: '', dataset: {}, listeners,
      classList: { toggle() {}, add() {}, remove() {} },
      querySelector: s => children[s] ??= node(),
      querySelectorAll: () => [],
      addEventListener: (type, fn) => { listeners[type] = fn; },
    };
  };
  const get = id => nodes[id] ??= node();
  return { getElementById: get, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };
}

test('after swapping with a ranked item the search box holds its plain name', async () => {
  const document = fakeDocument();
  const context = vm.createContext({
    document, window: { addEventListener() {}, removeEventListener() {} },
    VaultUtils: {}, MarketAPI: {}, console,
  });
  for (const file of ['rank-utils.js', 'shared.js', 'compare-chart.js']) vm.runInContext(source(file), context);
  vm.runInContext(source('panel.js') + `
    const days = [{ datetime: '2026-12-01T00:00:00Z', avg_price: 10, mod_rank: 5 }];
    fetchStats = async () => ({ closed: { '90days': days, '48hours': [] } });
    archiveDailyHistory = async (slug, fresh) => fresh;
    getWatchlist = async () => ({});
    trackRecentlyViewed = async () => {};
    renderSidebar = drawChart = drawCompareChart = () => {};
    globalThis.loaded = [];
    loadItem = (slug, view) => loaded.push([slug, view]);
    currentSlug = 'ash_prime_set';
    globalThis.start = () => renderItem('ash_prime_set',
      { closed: { '90days': [{ datetime: '2026-12-01T00:00:00Z', avg_price: 100 }] } }, null, {},
      { ...DEFAULT_SETTINGS, showVault: false, showArbitrage: false }, null, navigationId,
      { compare: { slug: 'arcane_energize', rank: 5 } });`, context);

  await context.start();
  await tick();
  const bar = document.getElementById('wfm-panel-compare-bar');
  expect(bar.innerHTML).toContain('Arcane Energize (R5 ★)');

  bar.querySelector('#wfm-panel-compare-swap').listeners.click();

  expect(document.getElementById('wfm-panel-search').value).toBe('Arcane Energize');
  expect(context.loaded[0][0]).toBe('arcane_energize');
});
