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
    const lists = {};
    const listeners = {};
    return {
      innerHTML: '', textContent: '', value: '', dataset: {}, listeners, lists,
      classList: { toggle() {}, add() {}, remove() {} },
      querySelector: s => children[s] ??= node(),
      querySelectorAll: s => lists[s] ?? [],
      addEventListener: (type, fn) => { listeners[type] = fn; },
    };
  };
  const get = id => nodes[id] ??= node();
  return { getElementById: get, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {}, node };
}

function panel() {
  const document = fakeDocument();
  const context = vm.createContext({
    document, window: { addEventListener() {}, removeEventListener() {} },
    VaultUtils: {}, MarketAPI: {}, console, URL, AbortController,
    location: { href: 'https://example.test/panel.html', search: '' },
    history: { replaceState() {} },
  });
  for (const file of ['rank-utils.js', 'shared.js', 'portfolio.js']) vm.runInContext(source(file), context);
  vm.runInContext(source('panel.js'), context);
  return { document, context };
}

test('a portfolio row opens its own mod rank, also after going back to it', async () => {
  const { document, context } = panel();
  const content = document.getElementById('wfm-panel-content');
  const button = document.node();
  button.dataset = { slug: 'arcane_energize', id: 'x' };
  content.lists['.wfm-pf-item'] = [button];
  vm.runInContext(`
    Portfolio.load = async () => [{ id: 'x', slug: 'arcane_energize', name: 'Arcane Energize', rank: 0, quantity: 1, buyPrice: 7, notes: '' }];
    Portfolio.loadPrices = async () => ({ 'arcane_energize|0': { price: 7, at: Date.now() } });
    updateNavBtns = () => {};
    globalThis.opened = [];
    const realLoadItem = loadItem;
    loadItem = (slug, view) => slug === PORTFOLIO_VIEW ? realLoadItem(slug, view) : opened.push([slug, view?.rank]);
  `, context);

  vm.runInContext('navigateTo(PORTFOLIO_VIEW)', context);
  await tick();
  button.listeners.click();
  vm.runInContext('navigateTo(PORTFOLIO_VIEW); navIndex--; loadItem(navHistory[navIndex], navViews[navIndex]);', context);
  expect(context.opened).toEqual([['arcane_energize', 0], ['arcane_energize', 0]]);
});

test('choosing another rank closes the add form', async () => {
  const { document, context } = panel();
  const content = document.getElementById('wfm-panel-content');
  const rankButton = document.node();
  rankButton.dataset = { rank: '0' };
  content.lists['.wfm-ph-rank-btn'] = [rankButton];
  vm.runInContext(`
    getWatchlist = async () => ({});
    trackRecentlyViewed = async () => {};
    renderSidebar = drawChart = () => {};
    currentSlug = 'arcane_energize';
    const day = (mod_rank, avg_price) => ({ datetime: '2026-12-01T00:00:00Z', avg_price, mod_rank });
    globalThis.start = () => renderItem('arcane_energize',
      { closed: { '90days': [day(0, 7), day(5, 122)] } }, null, {},
      { ...DEFAULT_SETTINGS, showVault: false, showArbitrage: false }, null, navigationId);
  `, context);
  await context.start();
  const zone = document.getElementById('wfm-panel-portfolio-zone');
  zone.innerHTML = '<form></form>';
  await rankButton.listeners.click();
  expect(zone.innerHTML).toBe('');
});

test('a rank with no recent sales opens the default rank instead of a dead end', async () => {
  const { document, context } = panel();
  vm.runInContext(`
    getWatchlist = async () => ({});
    trackRecentlyViewed = async () => {};
    renderSidebar = drawChart = () => {};
    currentSlug = 'arcane_energize';
    const day = (mod_rank, avg_price) => ({ datetime: '2026-12-01T00:00:00Z', avg_price, mod_rank });
    globalThis.start = () => renderItem('arcane_energize',
      { closed: { '90days': [day(0, 7), day(5, 122)] } }, null, {},
      { ...DEFAULT_SETTINGS, showVault: false, showArbitrage: false }, 3, navigationId);
  `, context);
  await context.start();
  const html = document.getElementById('wfm-panel-content').innerHTML;
  expect(html).toContain('wfm-ph-rank-btn active" data-rank="5"');
  expect(html).not.toContain('No price data');
});
