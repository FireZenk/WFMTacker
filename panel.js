/* ============================================================
   WFM Tracker — Dashboard panel
   Standalone extension page. Uses shared.js for data/chart/
   insight logic. Accesses storage directly (no message passing).
   ============================================================ */

'use strict';

// ── Storage (direct, no message relay needed in extension pages) ──────────────

function getWatchlist() {
  return browser.storage.local.get('watchlist').then(r => r.watchlist ?? {});
}

function saveWatchlist(list) {
  return browser.storage.local.set({ watchlist: list });
}

function getRecentlyViewed() {
  return browser.storage.local.get('recentlyViewed').then(r => r.recentlyViewed ?? []);
}

async function trackRecentlyViewed(slug, name) {
  const list = await getRecentlyViewed();
  const filtered = list.filter(e => e.slug !== slug);
  filtered.unshift({ slug, name });
  await browser.storage.local.set({ recentlyViewed: filtered.slice(0, 10) });
}

// ── State ─────────────────────────────────────────────────────────────────────

let currentSlug    = null;
let currentRange   = '90days';
let navigationId   = 0;
let navHistory     = [];
let navViews       = []; // per history entry: the { rank } it was opened with
let portfolioRequest = null; // navigationId of the portfolio on screen
let navIndex       = -1;
let sidebarTab     = 'watchlist'; // 'watchlist' | 'alerts'
let selectMode     = false;
let selectedSlugs  = new Set();
let disposeItemLifecycle = null;
let bundleController = null;
const VAULT_REFRESH_MS = 5 * 60 * 1000;
// Navigation history entry of the portfolio; item slugs never contain ':'.
const PORTFOLIO_VIEW = ':portfolio';
const TRADES_VIEW    = ':trades';
let refreshTrades    = null; // redraws the list of the trade log on screen

// ── Boot ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  const copy = document.getElementById('wfm-panel-copyright');
  if (copy) copy.textContent = `© ${new Date().getFullYear()} OptimusRex · v${browser.runtime.getManifest().version}`;

  setupSearch();
  setupImportButton();
  renderSidebar();

  document.getElementById('wfm-tab-watchlist')?.addEventListener('click', () => {
    sidebarTab = 'watchlist'; selectMode = false; selectedSlugs.clear(); renderSidebar();
  });
  document.getElementById('wfm-tab-alerts')?.addEventListener('click', () => {
    sidebarTab = 'alerts'; selectMode = false; selectedSlugs.clear(); renderSidebar();
  });

  document.getElementById('wfm-panel-open-settings')?.addEventListener('click', () => {
    browser.runtime.openOptionsPage();
  });

  document.getElementById('wfm-nav-back')?.addEventListener('click', () => {
    if (navIndex <= 0) return;
    navIndex--;
    loadItem(navHistory[navIndex], navViews[navIndex]);
    updateNavBtns();
  });

  document.getElementById('wfm-nav-fwd')?.addEventListener('click', () => {
    if (navIndex >= navHistory.length - 1) return;
    navIndex++;
    loadItem(navHistory[navIndex], navViews[navIndex]);
    updateNavBtns();
  });

  document.getElementById('wfm-panel-open-portfolio')?.addEventListener('click', () => {
    if (navHistory[navIndex] === PORTFOLIO_VIEW) loadItem(PORTFOLIO_VIEW);
    else navigateTo(PORTFOLIO_VIEW);
  });

  document.getElementById('wfm-panel-open-trades')?.addEventListener('click', () => {
    if (navHistory[navIndex] !== TRADES_VIEW) navigateTo(TRADES_VIEW);
  });

  browser.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.portfolio && portfolioRequest === navigationId) loadItem(PORTFOLIO_VIEW);
    if (area === 'local' && changes[TradeLog.KEY]) refreshTrades?.();
  });

  const slug = new URLSearchParams(location.search).get('item');
  if (slug) navigateTo(slug);
});

// ── Search ────────────────────────────────────────────────────────────────────

function toSlug(name) {
  return name.trim().toLowerCase()
    .replace(/['']/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, '_');
}

// Item list for the autocomplete: the copy stored by the last refresh, or the
// one bundled with the extension. Refreshed from the API once a week.
const ITEM_LIST_TTL = 7 * 86400000;
let itemIndex = [];

async function loadItemIndex() {
  let cached = null;
  try { cached = (await browser.storage.local.get('itemList')).itemList ?? null; } catch {}
  itemIndex = buildItemIndex(cached?.items);
  if (!itemIndex.length) {
    try {
      const res = await fetch(browser.runtime.getURL('items-data.json'));
      itemIndex = buildItemIndex(await res.json());
    } catch {}
  }
  if (cached?.items?.length && Date.now() - cached.at < ITEM_LIST_TTL) return;
  try {
    const res = await MarketAPI.fetch('https://api.warframe.market/v2/items', { headers: { 'Language': 'en' } });
    if (!res.ok) return;
    const items = compactItemList((await res.json()).data);
    if (!items) return;
    itemIndex = buildItemIndex(items);
    await browser.storage.local.set({ itemList: { at: Date.now(), items } });
  } catch {}
}

function setupSearch() {
  const input = document.getElementById('wfm-panel-search');
  const submit = attachAutocomplete(input, document.getElementById('wfm-panel-search-wrap'), {
    listId: 'wfm-panel-suggestions',
    onPick: item => { input.value = item.name; navigateTo(item.slug); },
    onUnknown: slug => navigateTo(slug),
  });

  // Search button click (the icon acts as submit)
  document.querySelector('.wfm-panel-search-icon')
    ?.addEventListener('click', submit);

  loadItemIndex();
}

// Item suggestions under `input`. Returns the function that submits what is typed.
function attachAutocomplete(input, wrap, { listId, onPick, onUnknown, onEscape }) {
  const optionId = i => `${listId.replace(/s$/, '')}-${i}`;
  const list  = document.createElement('ul');
  list.id = listId;
  list.className = 'wfm-panel-dropdown';
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  wrap.appendChild(list);
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');

  let results = [];
  let active  = -1;
  let timer   = null;

  function close() {
    clearTimeout(timer);
    results = [];
    active  = -1;
    list.hidden = true;
    list.innerHTML = '';
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function highlight(i) {
    active = i;
    list.querySelectorAll('.wfm-panel-result').forEach((el, n) => {
      const on = n === i;
      el.classList.toggle('wfm-panel-result-active', on);
      el.setAttribute('aria-selected', String(on));
      if (on) el.scrollIntoView?.({ block: 'nearest' });
    });
    if (i >= 0) input.setAttribute('aria-activedescendant', optionId(i));
    else input.removeAttribute('aria-activedescendant');
  }

  function suggest() {
    results = searchItems(itemIndex, input.value);
    if (!results.length) { close(); return; }
    list.innerHTML = results.map((item, i) =>
      `<li class="wfm-panel-result" id="${optionId(i)}" role="option" aria-selected="false" data-index="${i}">
        <span class="wfm-panel-result-name">${esc(item.name)}</span>
      </li>`).join('');
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    highlight(-1);
  }

  function open(item) {
    close();
    onPick(item);
  }

  // Enter opens the highlighted suggestion, else the item typed in full, else
  // the best match; an unknown name is still tried as typed.
  function submit() {
    clearTimeout(timer);
    const item = results[active] ?? exactItem(itemIndex, input.value) ?? searchItems(itemIndex, input.value, 1)[0];
    if (item) { open(item); return; }
    close();
    const slug = toSlug(input.value);
    if (slug) onUnknown(slug);
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(suggest, 200);
  });

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    else if (e.key === 'Escape') {
      const wasOpen = !list.hidden;
      if (wasOpen) e.preventDefault();
      close();
      if (!wasOpen) onEscape?.();
    }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (list.hidden) { if (e.key === 'ArrowDown') suggest(); return; }
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      // Cycles through the suggestions and the "nothing highlighted" position.
      highlight((active + 1 + step + results.length + 1) % (results.length + 1) - 1);
    }
  });

  // mousedown, not click: it fires before the input loses focus.
  list.addEventListener('mousedown', e => {
    const row = e.target.closest('.wfm-panel-result');
    if (!row) return;
    e.preventDefault();
    open(results[+row.dataset.index]);
  });

  input.addEventListener('blur', close);
  return submit;
}

// ── Navigation history ────────────────────────────────────────────────────────

function navigateTo(slug, view) {
  navHistory = navHistory.slice(0, navIndex + 1);
  navViews   = navViews.slice(0, navIndex + 1);
  navHistory.push(slug);
  navIndex = navHistory.length - 1;
  navViews[navIndex] = view;
  loadItem(slug, view);
  updateNavBtns();
}

function updateNavBtns() {
  const back = document.getElementById('wfm-nav-back');
  const fwd  = document.getElementById('wfm-nav-fwd');
  if (back) back.disabled = navIndex <= 0;
  if (fwd)  fwd.disabled  = navIndex >= navHistory.length - 1;
}

// ── Load item ─────────────────────────────────────────────────────────────────

// `view` carries { rank, range, compare: { slug, rank } } across a swap.
async function loadItem(slug, view = {}) {
  bundleController?.abort();
  bundleController = null;
  disposeItemLifecycle?.();
  disposeItemLifecycle = null;
  refreshTrades = null;
  const requestId = ++navigationId;
  currentSlug  = slug;
  currentRange = '90days'; // overridden by settings in renderItem

  const url = new URL(location.href);
  url.searchParams.set('item', slug);
  history.replaceState(null, '', url);
  if (slug === PORTFOLIO_VIEW) return showPortfolio(requestId);
  if (slug === TRADES_VIEW) return showTradeLog(requestId);

  // Update active state in sidebar
  document.querySelectorAll('.wfm-panel-wl-row').forEach(r => {
    r.classList.toggle('wfm-panel-wl-active', r.dataset.slug === slug);
  });

  const content = document.getElementById('wfm-panel-content');
  content.innerHTML = '<div class="wfm-panel-loading">Loading…</div>';

  try {
    const [statsData, v2Data, vaultData, settings, watchlist] = await Promise.all([
      fetchStats(slug),
      fetchItemV2(slug).catch(() => null),
      loadVaultData(),
      getSettings(),
      getWatchlist(),
    ]);

    if (currentSlug !== slug || requestId !== navigationId) return;
    statsData.archive = await archiveDailyHistory(slug, statsData.closed['90days'] || []);
    if (currentSlug !== slug || requestId !== navigationId) return;
    await renderItem(slug, statsData, v2Data, vaultData, settings, view.rank ?? watchlist[slug]?.rank ?? null, requestId, view);
  } catch (e) {
    if (currentSlug !== slug || requestId !== navigationId) return;
    disposeItemLifecycle?.();
    disposeItemLifecycle = null;
    content.innerHTML = `<div class="wfm-panel-error">Failed to load data for this item.</div>`;
  }
}

// ── Render item ───────────────────────────────────────────────────────────────

async function renderItem(slug, statsData, v2Data, vaultData, settings = DEFAULT_SETTINGS, savedRank = null, requestId = navigationId, view = {}) {
  currentRange = view.range ?? settings.defaultRange;
  const allDays90  = statsData.closed['90days']  || [];
  const allHours48 = statsData.closed['48hours'] || [];
  const rankSplit90  = splitByRank(allDays90);
  const rankSplit48  = splitByRank(allHours48);
  const hasRanks     = !!rankSplit90;
  // A rank nobody traded lately (an old portfolio or watchlist entry) would leave
  // no data and no rank buttons: fall back to the default one.
  const traded       = [rankSplit90, rankSplit48].some(split => split?.ranks.includes(savedRank));
  let   curRank      = hasRanks ? resolveRank(traded ? savedRank : null, rankSplit90) : null;

  let curDays90  = rankSplit90 ? (rankSplit90[`r${curRank}`] || []).slice(-90) : allDays90.slice(-90);
  let curHours48 = rankSplit48 ? (rankSplit48[`r${curRank}`] || []).slice(-48) : allHours48.slice(-48);

  const activeSet = curDays90.length ? curDays90 : curHours48;
  if (!activeSet.length) {
    document.getElementById('wfm-panel-content').innerHTML =
      '<div class="wfm-panel-error">No price data available for this item.</div>';
    return;
  }

  let curForecast = calcForecast(curDays90.length >= 7 ? curDays90 : curHours48);

  // 6-month and 1-year views read the local archive; the forecast stays on 90d.
  const archive      = statsData.archive ?? allDays90;
  const rankSplitArc = hasRanks ? splitByRank(archive) : null;
  const rangeView = () => {
    const days = LONG_RANGE_DAYS[currentRange];
    if (!days) return shortRangeView(currentRange, curDays90, curHours48, curForecast);
    const source = rankSplitArc ? (rankSplitArc[`r${curRank}`] || []) : archive;
    return { pts: sliceByDays(source, days), fd: null, days };
  };
  const zoomKey = () => `${currentRange}|${curRank}`;
  const itemName = slugToName(slug);
  let compare = null; // the second item, while comparing
  const showRange = () => {
    const { pts, fd, days, note: fallbackNote } = rangeView();
    let text = days ? rangeNote(pts, days) : (fallbackNote || '');
    if (compare) {
      // The second item follows the data actually shown for the first one.
      const hourly = (currentRange === '48hours') !== Boolean(fallbackNote);
      const other = days ? sliceByDays(compare.archive, days) : (hourly ? compare.hours48 : compare.days90);
      drawCompareChart({ name: itemName, points: pts }, { name: compare.name, points: other });
      let otherText = '';
      if (!other.length) otherText = `No data for ${compare.name} in this range.`;
      else if (days && rangeNote(other, days)) otherText = `${compare.name}: ${rangeNote(other, days)}`;
      if (days && text) text = `${itemName}: ${text}`;
      text = [text, otherText].filter(Boolean).join(' ');
    } else {
      drawChart(pts, fd, zoomKey());
    }
    const note = document.getElementById('wfm-panel-range-note');
    if (note) note.textContent = text;
  };

  const last    = activeSet[activeSet.length - 1] || {};
  const trend   = activeSet.length >= 8
    ? (activeSet[activeSet.length - 1].avg_price ?? 0) - (activeSet[activeSet.length - 8].avg_price ?? 0)
    : 0;

  const isPrime     = v2Data?.tags?.includes('prime') ?? slug.includes('prime');
  const ducats      = v2Data?.ducats ?? 0;
  const platPrice   = Math.round(last.wa_price ?? last.avg_price ?? 0);
  let vaultStatus = null;
  const vaultPromise = settings.showVault ? resolveVaultStatus(slug, vaultData, v2Data).catch(() => null) : null;

  const watchlist = await getWatchlist();
  if (currentSlug !== slug || requestId !== navigationId) return;
  const isWatched = !!watchlist[slug];

  await trackRecentlyViewed(slug, itemName);
  if (currentSlug !== slug || requestId !== navigationId) return;
  renderSidebar();

  function buildPanelStatsInner(d90, d48, fd) {
    const active      = d90.length ? d90 : d48;
    const lp          = active[active.length - 1] || {};
    const predicted7d = fd?.forecast?.[6] ?? null;
    const lp_plat     = Math.round(lp.wa_price ?? lp.avg_price ?? 0);
    const predStr     = predicted7d
      ? (predicted7d.avg > lp_plat
          ? `<span class="wfm-ph-up">↑ ${fmt(predicted7d.avg)}</span>`
          : `<span class="wfm-ph-down">↓ ${fmt(predicted7d.avg)}</span>`)
      : '—';
    return `
        <div class="wfm-ph-stat">
          <span class="wfm-ph-stat-label" data-tooltip="Lowest closed price in the last 24h">Min</span>
          <span class="wfm-ph-stat-val">${fmt(lp.min_price)}</span>
        </div>
        <div class="wfm-ph-stat">
          <span class="wfm-ph-stat-label" data-tooltip="Weighted average of all closed orders in the last 24h">Average</span>
          <span class="wfm-ph-stat-val wfm-ph-avg">${fmt(lp.avg_price ?? lp.wa_price)}</span>
        </div>
        <div class="wfm-ph-stat">
          <span class="wfm-ph-stat-label" data-tooltip="Highest closed price in the last 24h">Max</span>
          <span class="wfm-ph-stat-val">${fmt(lp.max_price)}</span>
        </div>
        <div class="wfm-ph-stat">
          <span class="wfm-ph-stat-label" data-tooltip="Middle price: half of trades were cheaper, half were more expensive">Median</span>
          <span class="wfm-ph-stat-val">${fmt(lp.median)}</span>
        </div>
        <div class="wfm-ph-stat">
          <span class="wfm-ph-stat-label" data-tooltip="Number of successfully closed trades in the last 24h">Volume</span>
          <span class="wfm-ph-stat-val">${lp.volume ?? '—'}</span>
        </div>
        ${settings.showForecast ? `
        <div class="wfm-ph-stat wfm-ph-stat-forecast">
          <span class="wfm-ph-stat-label" data-tooltip="Price prediction for 7 days from now, based on linear regression of the last 30 days">Forecast 7d</span>
          <span class="wfm-ph-stat-val">${predStr}</span>
          ${predicted7d ? `<span class="wfm-ph-stat-conf" data-tooltip="Confidence interval: actual price could differ by this amount based on historical volatility">±${fd.stdDev}p</span>` : ''}
        </div>` : ''}`;
  }

  function buildPanelInsights(d90, d48) {
    const active      = d90.length ? d90 : d48;
    const lp          = active[active.length - 1] || {};
    const lp_plat     = Math.round(lp.wa_price ?? lp.avg_price ?? 0);
    return buildInsightsHTML({
      signal:     settings.showSignal     ? calcSignal(d90)                        : null,
      volatility: settings.showVolatility ? calcVolatility(d90)                    : null,
      bestHour:   settings.showBestHour   ? calcBestHour(d48, settings.timezone)   : null,
      ducatData:  (isPrime && ducats > 0) ? { ducats, platPrice: lp_plat } : null,
      vaultStatus,
      liquidity:  settings.showLiquidity  ? calcLiquidity(d90)                     : null,
      settings,
    });
  }

  const content = document.getElementById('wfm-panel-content');
  content.innerHTML = `
    <div class="wfm-panel-item-header">
      <div class="wfm-panel-item-title-row">
        <span class="wfm-panel-item-name">${esc(itemName)}</span>
        ${trend !== 0 ? `<span class="wfm-panel-item-trend ${trend > 0 ? 'up' : 'down'}">${trend > 0 ? '▲' : '▼'} ${fmt(Math.abs(trend))} <span style="font-weight:400;opacity:0.6;font-size:10px">7d</span></span>` : ''}
        <button class="wfm-panel-watch-btn ${isWatched ? 'active' : ''}" id="wfm-panel-watch-btn">
          <svg viewBox="0 0 16 16" fill="${isWatched ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.4">
            <polygon points="8,2 10,6 14,6.5 11,9.5 11.8,14 8,11.8 4.2,14 5,9.5 2,6.5 6,6"/>
          </svg>
          ${isWatched ? 'Watching' : 'Watch'}
        </button>
        <button class="wfm-panel-export-btn" id="wfm-panel-portfolio-btn" data-tooltip="Record that you own this item">+ Portfolio</button>
        <button class="wfm-panel-export-btn" id="wfm-panel-export-btn" data-tooltip="Export price history as CSV">↓ CSV</button>
        <button class="wfm-panel-export-btn" id="wfm-panel-compare-btn" data-tooltip="Overlay a second item on this chart">⇄ Compare with…</button>
      </div>
      <div class="wfm-panel-compare-bar" id="wfm-panel-compare-bar"></div>
      <div id="wfm-panel-portfolio-zone"></div>

      <div class="wfm-ph-stats-row" id="wfm-panel-stats-row">
        ${buildPanelStatsInner(curDays90, curHours48, curForecast)}
      </div>
    </div>

    <div class="wfm-panel-tabs">
      <button class="wfm-panel-tab${currentRange === '90days'  ? ' active' : ''}" data-range="90days">90 days</button>
      <button class="wfm-panel-tab${currentRange === '48hours' ? ' active' : ''}" data-range="48hours">48 hours</button>
      <button class="wfm-panel-tab${currentRange === '180days' ? ' active' : ''}" data-range="180days">6 months</button>
      <button class="wfm-panel-tab${currentRange === '365days' ? ' active' : ''}" data-range="365days">1 year</button>
      ${hasRanks ? `
      <div class="wfm-ph-rank-toggle">
        ${rankSplit90.ranks.map(r => `<button class="wfm-ph-rank-btn${curRank === r ? ' active' : ''}" data-rank="${r}">${rankLabel(r, rankSplit90.ranks)}</button>`).join('')}
      </div>` : ''}
    </div>

    <div class="wfm-panel-chart-wrap" id="wfm-panel-chart-area"></div>
    <div class="wfm-panel-range-note" id="wfm-panel-range-note"></div>

    <div class="wfm-panel-legend" id="wfm-panel-legend">
      <span class="wfm-ph-leg wfm-ph-leg-avg" data-tooltip="Weighted average closed price per day">— Average</span>
      <span class="wfm-ph-leg wfm-ph-leg-band" data-tooltip="Daily price range: shaded area between lowest and highest closed prices">░ Min / Max</span>
      <span class="wfm-ph-leg wfm-ph-leg-vol" data-tooltip="Daily trade volume: number of successfully closed orders">▮ Volume</span>
      <span class="wfm-ph-leg wfm-ph-leg-forecast" data-tooltip="7-day price forecast projected using linear regression on the last 30 days">╌ Forecast</span>
    </div>

    <div id="wfm-panel-insights-zone">${buildPanelInsights(curDays90, curHours48)}</div>

    <div id="wfm-panel-arb-zone"></div>

    <div id="wfm-panel-notes-zone"></div>
  `;

  // A slow or failed membership lookup never delays the chart. A later
  // refresh supersedes any earlier request, including on navigation back.
  let vaultGeneration = 0;
  let disposed = false;
  function applyVault(promise) {
    const generation = ++vaultGeneration;
    const apply = result => {
      if (disposed || generation !== vaultGeneration || currentSlug !== slug || requestId !== navigationId) return;
      vaultStatus = result;
      const zone = document.getElementById('wfm-panel-insights-zone');
      if (zone) zone.innerHTML = buildPanelInsights(curDays90, curHours48);
    };
    promise.then(apply, () => apply(null));
  }
  if (vaultPromise) applyVault(vaultPromise);
  const refreshVault = () => {
    if (disposed || currentSlug !== slug || requestId !== navigationId || document.visibilityState === 'hidden') return;
    applyVault(resolveVaultStatus(slug, vaultData, v2Data));
  };
  const onVisibility = () => { if (document.visibilityState !== 'hidden') refreshVault(); };
  let vaultTimer;
  if (settings.showVault) {
    if (typeof setInterval === 'function') vaultTimer = setInterval(refreshVault, VAULT_REFRESH_MS);
    window.addEventListener('focus', refreshVault);
    document.addEventListener('visibilitychange', onVisibility);
  }

  const onResize = () => showRange();
  window.addEventListener('resize', onResize, { passive: true });
  disposeItemLifecycle = () => {
    disposed = true;
    if (vaultTimer != null) clearInterval(vaultTimer);
    window.removeEventListener?.('focus', refreshVault);
    document.removeEventListener?.('visibilitychange', onVisibility);
    window.removeEventListener?.('resize', onResize);
  };

  showRange();

  content.querySelectorAll('.wfm-panel-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      content.querySelectorAll('.wfm-panel-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentRange = btn.dataset.range;
      showRange();
    });
  });

  if (hasRanks) {
    content.querySelectorAll('.wfm-ph-rank-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        curRank = +btn.dataset.rank;
        document.getElementById('wfm-panel-portfolio-zone').innerHTML = '';
        if (navViews[navIndex]) navViews[navIndex] = { rank: curRank };
        content.querySelectorAll('.wfm-ph-rank-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        const list = await getWatchlist();
        if (list[slug]) { list[slug].rank = curRank; await saveWatchlist(list); }

        curDays90   = (rankSplit90[`r${curRank}`] || []).slice(-90);
        curHours48  = (rankSplit48?.[`r${curRank}`] || []).slice(-48);
        curForecast = calcForecast(curDays90.length >= 7 ? curDays90 : curHours48);

        renderStats();
        document.getElementById('wfm-panel-insights-zone').innerHTML = buildPanelInsights(curDays90, curHours48);

        showRange();
      });
    });
  }

  // ── Comparison ──
  const singleLegend = document.getElementById('wfm-panel-legend')?.innerHTML ?? '';
  let compareGeneration = 0;

  function renderStats() {
    const row = document.getElementById('wfm-panel-stats-row');
    if (!row) return;
    const figures = (name, d90, d48) => ({ name, latest: (d90.length ? d90 : d48).at(-1), hourly: !d90.length });
    row.innerHTML = compare
      ? buildCompareStats(
          figures(itemName, curDays90, curHours48),
          figures(compare.name, compare.days90, compare.hours48))
      : buildPanelStatsInner(curDays90, curHours48, curForecast);
  }

  function renderComparison() {
    renderStats();
    const legend = document.getElementById('wfm-panel-legend');
    if (legend) {
      legend.innerHTML = compare
        ? `<span class="wfm-ph-leg wfm-ph-leg-avg">— ${esc(itemName)}</span>
           <span class="wfm-ph-leg wfm-ph-leg-compare">— ${esc(compare.name)}</span>`
        : singleLegend;
    }
    showRange();
  }

  function renderCompareBar(message = '') {
    const bar = document.getElementById('wfm-panel-compare-bar');
    if (!bar) return;
    bar.innerHTML = `
      ${compare ? `
        <span>Comparing with <b class="wfm-panel-compare-name compare">${esc(compare.name)}</b></span>
        <button class="wfm-panel-export-btn" id="wfm-panel-compare-swap">⇄ Swap</button>
        <button class="wfm-panel-export-btn" id="wfm-panel-compare-remove">✕ Remove</button>` : ''}
      ${message ? `<span class="wfm-panel-compare-msg" role="status">${esc(message)}</span>` : ''}`;
    bar.querySelector('#wfm-panel-compare-swap')?.addEventListener('click', () => {
      // Replaces the current history entry: swapping is not a new visit.
      const other = compare;
      navHistory[navIndex] = other.slug;
      navViews[navIndex] = { rank: other.rank };
      const input = document.getElementById('wfm-panel-search');
      if (input) input.value = slugToName(other.slug);
      loadItem(other.slug, { rank: other.rank, range: currentRange, compare: { slug, rank: curRank } });
    });
    bar.querySelector('#wfm-panel-compare-remove')?.addEventListener('click', () => {
      compareGeneration++;
      compare = null;
      renderCompareBar();
      renderComparison();
    });
  }

  function openComparePicker() {
    const bar = document.getElementById('wfm-panel-compare-bar');
    if (!bar) return;
    compareGeneration++; // drops a comparison still loading
    bar.innerHTML = `
      <div class="wfm-panel-compare-wrap" id="wfm-panel-compare-wrap">
        <input id="wfm-panel-compare-input" class="wfm-panel-search" type="text"
          placeholder="Compare with…" aria-label="Compare with" autocomplete="off" spellcheck="false">
      </div>
      <button class="wfm-panel-export-btn" id="wfm-panel-compare-cancel">Cancel</button>`;
    const input = bar.querySelector('#wfm-panel-compare-input');
    attachAutocomplete(input, bar.querySelector('#wfm-panel-compare-wrap'), {
      listId: 'wfm-panel-compare-suggestions',
      onPick: item => startCompare(item.slug),
      onUnknown: other => startCompare(other),
      onEscape: () => renderCompareBar(),
    });
    bar.querySelector('#wfm-panel-compare-cancel').addEventListener('click', () => renderCompareBar());
    input.focus();
  }

  async function startCompare(otherSlug, wantedRank = null) {
    if (otherSlug === slug) { renderCompareBar('Pick a different item to compare with.'); return; }
    const generation = ++compareGeneration;
    const isStale = () => disposed || generation !== compareGeneration || requestId !== navigationId;
    const name = slugToName(otherSlug);
    renderCompareBar(`Loading ${name}…`);
    try {
      const [data, list] = await Promise.all([fetchStats(otherSlug), getWatchlist()]);
      if (isStale()) return;
      const days   = data.closed['90days']  || [];
      const hours  = data.closed['48hours'] || [];
      const stored = await archiveDailyHistory(otherSlug, days);
      if (isStale()) return;
      const split90 = splitByRank(days);
      const rank    = split90 ? resolveRank(wantedRank ?? list[otherSlug]?.rank ?? null, split90) : null;
      const ofRank  = points => split90 ? (splitByRank(points)?.[`r${rank}`] ?? []) : points;
      const days90  = ofRank(days).slice(-90);
      const hours48 = ofRank(hours).slice(-48);
      if (!days90.length && !hours48.length) { renderCompareBar(`No price data for ${name}.`); return; }
      compare = {
        slug: otherSlug,
        name: split90 ? `${name} (${rankLabel(rank, split90.ranks)})` : name,
        rank, days90, hours48, archive: ofRank(stored),
      };
      renderCompareBar();
      renderComparison();
    } catch {
      if (!isStale()) renderCompareBar(`Failed to load ${name}.`);
    }
  }

  content.querySelector('#wfm-panel-compare-btn')?.addEventListener('click', openComparePicker);
  if (view.compare) startCompare(view.compare.slug, view.compare.rank);

  content.querySelector('#wfm-panel-portfolio-btn')?.addEventListener('click', () => {
    const latest = () => (curDays90.length ? curDays90 : curHours48).at(-1) ?? {};
    Portfolio.mountAddForm(document.getElementById('wfm-panel-portfolio-zone'), {
      price: Math.round(latest().wa_price ?? latest().avg_price ?? 0),
      item: { slug, name: itemName, rank: hasRanks ? curRank : null,
        rankText: hasRanks ? rankLabel(curRank, rankSplit90.ranks) : '' },
    });
  });

  content.querySelector('#wfm-panel-watch-btn').addEventListener('click', async () => {
    const liveSet = curDays90.length ? curDays90 : curHours48;
    const livePrice = Math.round((liveSet.at(-1) ?? {}).wa_price ?? (liveSet.at(-1) ?? {}).avg_price ?? 0);
    await toggleWatch(slug, itemName, livePrice, hasRanks ? curRank : null);
    renderSidebar();
    const btn = content.querySelector('#wfm-panel-watch-btn');
    const list = await getWatchlist();
    const watched = !!list[slug];
    btn.classList.toggle('active', watched);
    btn.innerHTML = `
      <svg viewBox="0 0 16 16" fill="${watched ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.4">
        <polygon points="8,2 10,6 14,6.5 11,9.5 11.8,14 8,11.8 4.2,14 5,9.5 2,6.5 6,6"/>
      </svg>
      ${watched ? 'Watching' : 'Watch'}`;
    renderNotesZone(watched, list[slug]?.note ?? '');
  });

  content.querySelector('#wfm-panel-export-btn').addEventListener('click', () => {
    const rows = [['date', 'avg_price', 'wa_price', 'min_price', 'max_price', 'volume', 'mod_rank']];
    const allDays = statsData.closed['90days'] || [];
    allDays.forEach(d => rows.push([
      d.datetime ?? '', d.avg_price ?? '', d.wa_price ?? '',
      d.min_price ?? '', d.max_price ?? '', d.volume ?? '', d.mod_rank ?? '',
    ]));
    downloadCSV(rows, `wfm-${slug}-90d.csv`);
  });

  const renderNotesZone = (watched, note = '') => {
    const zone = document.getElementById('wfm-panel-notes-zone');
    if (!zone) return;
    if (!watched) { zone.innerHTML = ''; return; }
    zone.innerHTML = `
      <div class="wfm-panel-notes">
        <textarea class="wfm-panel-notes-input" placeholder="Add a note…" maxlength="500">${esc(note)}</textarea>
      </div>`;
    const ta = zone.querySelector('.wfm-panel-notes-input');
    ta.addEventListener('input', debounce(async () => {
      const list = await getWatchlist();
      if (list[slug]) { list[slug].note = ta.value; await saveWatchlist(list); }
    }, 500));
  };

  renderNotesZone(isWatched, watchlist[slug]?.note ?? '');



  if (slug.endsWith('_set') && settings.showArbitrage) {
    loadArbitrage(slug, statsData);
  }
}

// ── Portfolio ─────────────────────────────────────────────────────────────────

// Called by loadItem, which has already dropped the previous view.
async function showPortfolio(requestId, { force = false } = {}) {
  bundleController?.abort();
  const controller = new AbortController();
  bundleController = controller;
  currentSlug = null;
  portfolioRequest = requestId;
  const content = document.getElementById('wfm-panel-content');
  const isCurrent = () => requestId === navigationId && !controller.signal.aborted;
  document.querySelectorAll('.wfm-panel-wl-row').forEach(row => row.classList.toggle('wfm-panel-wl-active', false));
  content.innerHTML = '<div class="wfm-panel-loading">Loading portfolio…</div>';

  const reload = opts => {
    if (isCurrent()) showPortfolio(++navigationId, opts);
  };
  const render = (entries, prices, status) => {
    const s = Portfolio.summarize(entries, prices);
    content.innerHTML = buildPortfolioHTML(s, status);
    content.querySelector('#wfm-pf-refresh')?.addEventListener('click', () => reload({ force: true }));
    content.querySelectorAll('.wfm-pf-item').forEach(btn => btn.addEventListener('click', () => {
      const input = document.getElementById('wfm-panel-search');
      if (input) input.value = slugToName(btn.dataset.slug);
      const { slug, rank } = s.rows.find(r => r.id === btn.dataset.id);
      navigateTo(slug, rank == null ? undefined : { rank });
    }));
    content.querySelectorAll('.wfm-pf-remove').forEach(btn => btn.addEventListener('click', async () => {
      const row = s.rows.find(r => r.id === btn.dataset.id);
      if (!confirm(`Remove ${row.quantity} × ${row.name} from your portfolio?`)) return;
      try {
        await Portfolio.remove(row.id);
        reload();
      } catch {
        if (isCurrent()) render(entries, prices, 'Could not remove the item.');
      }
    }));
  };

  try {
    const [entries, cached] = await Promise.all([Portfolio.load(), Portfolio.loadPrices()]);
    if (!isCurrent()) return;
    const stale = entries.some(e => force || Portfolio.isStale(cached[Portfolio.priceKey(e.slug, e.rank)]));
    render(entries, cached, stale ? 'Updating prices…' : '');
    if (!stale) return;
    const { prices, failed } = await Portfolio.refreshPrices(entries,
      async slug => (await fetchStats(slug, controller.signal)).closed, { force });
    if (!isCurrent()) return;
    // Re-read: an entry may have been removed while prices were loading.
    const latest = await Portfolio.load();
    if (!isCurrent()) return;
    render(latest, prices, failed
      ? `Could not update ${failed} ${failed === 1 ? 'item' : 'items'}. Last known prices are kept; “—” means there is none yet.` : '');
  } catch {
    if (isCurrent()) content.innerHTML = '<div class="wfm-panel-error">Failed to load your portfolio.</div>';
  }
}

const plat = n => `${Math.round(n * 100) / 100}p`;
const gain = n => `<span class="${n > 0 ? 'wfm-pf-up' : n < 0 ? 'wfm-pf-down' : ''}">${n > 0 ? '+' : ''}${plat(n)}</span>`;

function buildPortfolioHTML({ rows, value, cost, pnl, unpriced }, status = '') {
  if (!rows.length) {
    return '<div class="wfm-pf"><h2 class="wfm-pf-title">Portfolio</h2><div class="wfm-pf-empty">No items yet. Open an item you own and click “+ Portfolio”.</div></div>';
  }
  const priced = rows.length > unpriced;
  return `
    <div class="wfm-pf">
      <div class="wfm-pf-head">
        <h2 class="wfm-pf-title">Portfolio</h2>
        <button class="wfm-panel-export-btn" id="wfm-pf-refresh">↻ Refresh prices</button>
        <span class="wfm-pf-msg" role="status">${esc(status)}</span>
      </div>
      <div class="wfm-pf-totals">
        <div>Total value <b>${priced ? plat(value) : '—'}</b></div>
        <div>Invested <b>${priced ? plat(cost) : '—'}</b></div>
        <div>Total P&amp;L <b>${priced ? gain(pnl) : '—'}</b></div>
      </div>
      ${unpriced ? `<div class="wfm-pf-msg">${unpriced} ${unpriced === 1 ? 'entry has' : 'entries have'} no current price and ${unpriced === 1 ? 'is' : 'are'} not included in the totals.</div>` : ''}
      <table class="wfm-pf-table">
        <thead><tr><th>Item</th><th>Qty</th><th>Buy price</th><th>Current price</th><th>Current value</th><th>P&amp;L</th><th>Notes</th><th></th></tr></thead>
        <tbody>${rows.map(r => `
          <tr>
            <td><button class="wfm-pf-item" data-slug="${esc(r.slug)}" data-id="${esc(r.id)}">${esc(r.name)}</button>${r.rank != null ? ` <span class="wfm-pf-rank">R${Number(r.rank)}</span>` : ''}</td>
            <td>${Number(r.quantity)}</td>
            <td>${plat(r.buyPrice)}</td>
            <td>${r.price === null ? '—' : plat(r.price)}</td>
            <td>${r.value === null ? '—' : plat(r.value)}</td>
            <td>${r.pnl === null ? '—' : gain(r.pnl)}</td>
            <td class="wfm-pf-notes">${esc(r.notes)}</td>
            <td><button class="wfm-pf-remove" data-id="${esc(r.id)}" title="Remove from portfolio" aria-label="Remove ${esc(r.name)} from portfolio">✕</button></td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

// ── Trade log ─────────────────────────────────────────────────────────────────

// Called by loadItem. The form and the filters are drawn once; only the list is
// redrawn, so a change made in another tab never wipes what is being typed.
async function showTradeLog(requestId) {
  currentSlug = null;
  const content = document.getElementById('wfm-panel-content');
  const isCurrent = () => requestId === navigationId;
  document.querySelectorAll('.wfm-panel-wl-row').forEach(row => row.classList.toggle('wfm-panel-wl-active', false));

  const today = TradeLog.localDay();
  content.innerHTML = `
    <div class="wfm-pf wfm-tl">
      <h2 class="wfm-pf-title">Trade log</h2>
      <form class="wfm-pf-form" id="wfm-tl-form" novalidate>
        <label>Item <span class="wfm-tl-item-wrap" id="wfm-tl-item-wrap"><input id="wfm-tl-item" type="text" maxlength="${TradeLog.NAME_MAX}" autocomplete="off" spellcheck="false"></span></label>
        <label>Quantity <input id="wfm-tl-quantity" type="number" min="1" step="1" value="1"></label>
        <label>Buy price (each) <input id="wfm-tl-buy" type="number" min="0" step="any"></label>
        <label>Sell price (each) <input id="wfm-tl-sell" type="number" min="0" step="any"></label>
        <label>Date <input id="wfm-tl-date" type="date" value="${today}" max="${today}"></label>
        <button type="submit" class="wfm-pf-btn" id="wfm-tl-add">Add trade</button>
        <span class="wfm-pf-msg" id="wfm-tl-msg" role="status"></span>
      </form>
      <div class="wfm-pf-form" id="wfm-tl-filters">
        <label>Filter by item <input id="wfm-tl-filter-item" type="text" autocomplete="off" spellcheck="false"></label>
        <label>From <input id="wfm-tl-from" type="date"></label>
        <label>To <input id="wfm-tl-to" type="date"></label>
        <button type="button" class="wfm-pf-btn" id="wfm-tl-clear">Clear filters</button>
        <button type="button" class="wfm-pf-btn" id="wfm-tl-export" data-tooltip="Export the trades shown as CSV">↓ CSV</button>
      </div>
      <div id="wfm-tl-list"><div class="wfm-pf-empty">Loading trades…</div></div>
    </div>`;

  const field = id => content.querySelector(`#wfm-tl-${id}`);
  const list  = field('list');
  const msg   = field('msg');
  const exportBtn = field('export');
  let trades = [];
  let shown  = [];

  const renderList = () => {
    const query = normalizeSearch(field('filter-item').value);
    const filters = { from: field('from').value, to: field('to').value,
      matches: t => normalizeSearch(t.name).includes(query) };
    const s = TradeLog.summarize(TradeLog.filterTrades(trades, filters));
    shown = s.rows;
    exportBtn.disabled = !shown.length;
    list.innerHTML = buildTradesHTML(s, trades.length);
    list.querySelectorAll('.wfm-pf-item').forEach(btn => btn.addEventListener('click', () => {
      const input = document.getElementById('wfm-panel-search');
      if (input) input.value = slugToName(btn.dataset.slug);
      navigateTo(btn.dataset.slug);
    }));
    list.querySelectorAll('.wfm-pf-remove').forEach(btn => btn.addEventListener('click', async () => {
      const t = shown.find(r => r.id === btn.dataset.id);
      if (!confirm(`Remove the trade of ${t.quantity} × ${t.name} (${t.date}) from your log?`)) return;
      try {
        await TradeLog.remove(t.id);
        msg.textContent = '';
      } catch {
        msg.textContent = 'Could not remove the trade.';
      }
      await refresh();
    }));
  };
  // Only the latest read is drawn: an older one may finish after it.
  let reads = 0;
  const refresh = async () => {
    const read = ++reads;
    try {
      const loaded = await TradeLog.load();
      if (!isCurrent() || read !== reads) return;
      trades = loaded;
      renderList();
    } catch {
      if (isCurrent() && read === reads) list.innerHTML = '<div class="wfm-panel-error">Failed to load your trades.</div>';
    }
  };
  refreshTrades = refresh;
  exportBtn.disabled = true;

  // Enter in the item field picks a suggestion and moves on instead of submitting.
  const itemInput = field('item');
  attachAutocomplete(itemInput, field('item-wrap'), {
    listId: 'wfm-tl-suggestions',
    onPick: item => { itemInput.value = item.name; field('quantity').focus(); },
    onUnknown: () => field('quantity').focus(), // not on the market (a riven…): kept as typed
  });

  const submit = field('add');
  field('form').addEventListener('submit', async e => {
    e.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    let pause = 0;
    try {
      const known = exactItem(itemIndex, itemInput.value);
      const t = await TradeLog.add({ name: known?.name ?? itemInput.value, slug: known?.slug,
        quantity: field('quantity').value, buyPrice: field('buy').value,
        sellPrice: field('sell').value, date: field('date').value });
      msg.textContent = `Added ${t.quantity} × ${t.name}.`;
      itemInput.value = field('buy').value = field('sell').value = '';
      field('quantity').value = '1';
      pause = Portfolio.ADD_PAUSE; // the second click of a double click
      await refresh();
    } catch (error) {
      msg.textContent = error.message;
    } finally {
      if (pause) setTimeout(() => { submit.disabled = false; }, pause);
      else submit.disabled = false;
    }
  });

  for (const id of ['filter-item', 'from', 'to']) field(id).addEventListener('input', renderList);
  field('clear').addEventListener('click', () => {
    field('filter-item').value = field('from').value = field('to').value = '';
    renderList();
  });
  exportBtn.addEventListener('click', () => {
    downloadCSV(TradeLog.toCSVRows(shown), `wfm-trades-${TradeLog.localDay()}.csv`);
  });

  await refresh();
}

// `rows` come oldest first, the order the running total adds up in; the table
// shows the newest on top. `logged` counts the trades before filtering.
function buildTradesHTML({ rows, total }, logged) {
  if (!logged) return '<div class="wfm-pf-empty">No trades yet. Log a completed trade with the form above.</div>';
  if (!rows.length) return '<div class="wfm-pf-empty">No trades match these filters.</div>';
  return `
    <div class="wfm-pf-totals">
      <div>Realized P&amp;L <b>${gain(total)}</b></div>
      <div>Trades <b>${rows.length}${rows.length < logged ? ` of ${logged}` : ''}</b></div>
    </div>
    <div class="wfm-tl-scroll"><table class="wfm-pf-table">
      <thead><tr><th>Date</th><th>Item</th><th>Qty</th><th>Buy price</th><th>Sell price</th><th>P&amp;L</th><th>Running total</th><th></th></tr></thead>
      <tbody>${[...rows].reverse().map(t => `
        <tr>
          <td>${esc(t.date)}</td>
          <td>${t.slug ? `<button class="wfm-pf-item" data-slug="${esc(t.slug)}">${esc(t.name)}</button>` : esc(t.name)}</td>
          <td>${Number(t.quantity)}</td>
          <td>${plat(t.buyPrice)}</td>
          <td>${plat(t.sellPrice)}</td>
          <td>${gain(t.pnl)}</td>
          <td>${gain(t.runningTotal)}</td>
          <td><button class="wfm-pf-remove" data-id="${esc(t.id)}" title="Remove from trade log" aria-label="Remove ${esc(t.name)} from trade log">✕</button></td>
        </tr>`).join('')}
      </tbody>
    </table></div>`;
}

// ── CSV export ────────────────────────────────────────────────────────────────

function downloadCSV(rows, filename) {
  const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })),
    download: filename,
  });
  a.click();
  URL.revokeObjectURL(a.href);
}

async function exportWatchlistCSV() {
  const list = await getWatchlist();
  const rows = [['name', 'slug', 'last_price', 'price_at_add', 'added_at', 'alert_below', 'alert_above', 'rank', 'note']];
  Object.values(list).forEach(item => rows.push([
    item.name, item.slug, item.lastPrice ?? '', item.priceAtAdd ?? '',
    item.addedAt ? new Date(item.addedAt).toISOString().slice(0, 10) : '',
    item.alert?.below ?? '', item.alert?.above ?? '',
    item.rank ?? '', item.note ?? '',
  ]));
  downloadCSV(rows, `wfm-watchlist-${new Date().toISOString().slice(0, 10)}.csv`);
}

// ── CSV import ──────────────────────────────────────────────────────────────────

async function importWatchlistCSV(file) {
  const text     = await file.text();
  const imported = csvToWatchlist(text);
  const count    = Object.keys(imported).length;
  if (!count) {
    alert('No valid items found in CSV. Make sure the file has a "slug" column.');
    return;
  }
  const current = await getWatchlist();
  // Overwrite matching slugs, keep the rest.
  await saveWatchlist({ ...current, ...imported });
  await renderSidebar();
}

function setupImportButton() {
  const importBtn  = document.getElementById('wfm-panel-wl-import');
  const importFile = document.getElementById('wfm-panel-wl-import-file');
  if (!importBtn || !importFile) return;
  importBtn.addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', async () => {
    const file = importFile.files[0];
    importFile.value = '';  // allow re-importing the same file
    if (!file) return;
    try {
      await importWatchlistCSV(file);
    } catch (e) {
      console.warn('[WFM-PH] import error:', e.message);
      alert('Could not import CSV: ' + e.message);
    }
  });
}

function drawChart(points, forecastData = null, zoomKey = '') {
  const area = document.getElementById('wfm-panel-chart-area');
  if (!area) return;
  ChartZoom.render(area, zoomKey, points, forecastData, (pts, fd, timeAxis) => {
    const W = area.clientWidth || 900;
    const H = Math.max(200, Math.round(W * 0.22));
    area.innerHTML = buildChart(pts, W, H, fd, timeAxis);
    setupChartTooltips(area);
  });
}

function drawCompareChart(a, b) {
  const area = document.getElementById('wfm-panel-chart-area');
  if (!area) return;
  const W = area.clientWidth || 900;
  const H = Math.max(200, Math.round(W * 0.22));
  ChartZoom.disable(area);
  area.innerHTML = buildCompareChart(a, b, W, H);
  setupChartTooltips(area);
}

// ── Watchlist toggle ──────────────────────────────────────────────────────────

async function toggleWatch(slug, name, price, rank = null) {
  const list = await getWatchlist();
  if (list[slug]) {
    delete list[slug];
  } else {
    list[slug] = {
      name,
      slug,
      addedAt: Date.now(),
      priceAtAdd: price,
      lastPrice: price,
      lastChecked: Date.now(),
      alert: { below: null, above: null },
      rank,
      note: '',
    };
  }
  await saveWatchlist(list);
  return list;
}

// ── Sidebar / Watchlist ───────────────────────────────────────────────────────

// Measures each threshold against the same price the background alert fires on:
// below against the cheapest live sell order, above against the priciest live
// buy order. Falls back to lastPrice for items the background hasn't re-checked
// since the switch off the 90-day average.
function alertProximity(item, below, above) {
  const entries = [];
  const sell = item.minSell ?? item.lastPrice;
  const buy  = item.maxBuy  ?? item.lastPrice;
  if (below != null && sell > 0) {
    const dist    = sell - below;
    const pct     = Math.round((dist / sell) * 100);
    const fill    = Math.min(100, Math.round((below / sell) * 100));
    const urgent  = pct <= 5 ? 'red' : pct <= 20 ? 'orange' : 'teal';
    entries.push({ dir: 'below', price: sell, threshold: below, dist, pct, fill, urgent });
  }
  if (above != null && buy > 0) {
    const dist    = above - buy;
    const pct     = Math.round((dist / above) * 100);
    const fill    = Math.min(100, Math.round((buy / above) * 100));
    const urgent  = pct <= 5 ? 'red' : pct <= 20 ? 'orange' : 'teal';
    entries.push({ dir: 'above', price: buy, threshold: above, dist, pct, fill, urgent });
  }
  return entries;
}

async function renderSidebar() {
  const list    = await getWatchlist();
  const slugs   = Object.keys(list);
  const body    = document.getElementById('wfm-panel-wl-body');
  const count   = document.getElementById('wfm-panel-wl-count');
  const alertCount    = document.getElementById('wfm-panel-alert-count');
  const refreshBtn    = document.getElementById('wfm-panel-wl-refresh');
  const bundleBtn     = document.getElementById('wfm-panel-wl-bundle');
  const exportBtn     = document.getElementById('wfm-panel-wl-export');
  const importBtn     = document.getElementById('wfm-panel-wl-import');
  const selectBtn     = document.getElementById('wfm-panel-wl-select');
  const selectBar     = document.getElementById('wfm-panel-select-bar');
  const recentSection = document.getElementById('wfm-panel-recent-section');
  const recentBody    = document.getElementById('wfm-panel-recent-body');

  // Tab active state
  document.getElementById('wfm-tab-watchlist').classList.toggle('active', sidebarTab === 'watchlist');
  document.getElementById('wfm-tab-alerts').classList.toggle('active', sidebarTab === 'alerts');

  // Recently viewed (only in watchlist tab)
  const recent = await getRecentlyViewed();
  if (recent.length && sidebarTab === 'watchlist') {
    recentSection.style.display = '';
    recentBody.innerHTML = recent.map(e => `
      <div class="wfm-panel-recent-row ${e.slug === currentSlug ? 'wfm-panel-wl-active' : ''}" data-slug="${e.slug}">
        ${esc(e.name)}
      </div>`).join('');
    recentBody.querySelectorAll('.wfm-panel-recent-row').forEach(row =>
      row.addEventListener('click', () => navigateTo(row.dataset.slug))
    );
  } else {
    recentSection.style.display = 'none';
  }

  count.textContent = slugs.length;

  // Alert count badge — any alert type (plat below/above or ducat-per-plat).
  const alertItems = slugs.filter(s =>
    list[s].alert?.below != null || list[s].alert?.above != null || list[s].alert?.dpp != null);
  // Alert center is a price-proximity view, so it only covers below/above.
  const proximityItems = slugs.filter(s =>
    list[s].alert?.below != null || list[s].alert?.above != null);
  if (alertItems.length) {
    alertCount.textContent = alertItems.length;
    alertCount.style.display = '';
  } else {
    alertCount.style.display = 'none';
  }

  if (!slugs.length) {
    body.innerHTML = '<div class="wfm-panel-wl-empty">No items yet.<br>Click Watch on any item to add it.</div>';
    refreshBtn.style.display = 'none';
    bundleBtn.style.display  = 'none';
    exportBtn.style.display  = 'none';
    selectBtn.style.display  = 'none';
    selectBar.style.display  = 'none';
    selectMode = false;
    selectedSlugs.clear();
    return;
  }

  // ── Alert center tab ────────────────────────────────────────
  if (sidebarTab === 'alerts') {
    refreshBtn.style.display = 'none';
    bundleBtn.style.display  = 'none';
    exportBtn.style.display  = 'none';
    importBtn.style.display  = 'none';
    selectBtn.style.display  = 'none';
    selectBar.style.display  = 'none';

    if (!proximityItems.length) {
      body.innerHTML = '<div class="wfm-panel-wl-empty">No price alerts set.<br>Add Below / Above thresholds in Watchlist.</div>';
      return;
    }

    const sorted = proximityItems
      .flatMap(s => alertProximity(list[s], list[s].alert?.below, list[s].alert?.above)
        .map(e => ({ slug: s, item: list[s], ...e })))
      .sort((a, b) => a.pct - b.pct);

    body.innerHTML = sorted.map(({ slug, item, dir, price, threshold, dist, pct, fill, urgent }) => `
      <div class="wfm-panel-ac-row ${slug === currentSlug ? 'wfm-panel-wl-active' : ''}" data-slug="${slug}">
        <div class="wfm-panel-ac-title">
          <span class="wfm-panel-ac-name">${esc(item.name)}</span>
          <span class="wfm-panel-ac-dir ${urgent}">${dir === 'below' ? '↓' : '↑'} ${threshold}p</span>
        </div>
        <div class="wfm-panel-ac-meta">
          <span data-tooltip="${dir === 'below' ? 'Cheapest live sell order' : 'Priciest live buy order'}">${price}p → ${threshold}p</span>
          <span class="${urgent}">${dist >= 0 ? dist + 'p away' : 'TRIGGERED'} (${pct}%)</span>
        </div>
        <div class="wfm-panel-ac-bar-wrap">
          <div class="wfm-panel-ac-bar ${urgent}" style="width:${fill}%"></div>
        </div>
      </div>`).join('');

    body.querySelectorAll('.wfm-panel-ac-row').forEach(row =>
      row.addEventListener('click', () => navigateTo(row.dataset.slug))
    );
    return;
  }

  // ── Watchlist tab ────────────────────────────────────────────
  refreshBtn.style.display = '';
  bundleBtn.style.display  = slugs.length >= 2 ? '' : 'none';
  exportBtn.style.display  = '';
  importBtn.style.display  = '';
  selectBtn.style.display  = '';
  exportBtn.onclick = () => exportWatchlistCSV();
  bundleBtn.onclick = () => showBundleDeals();

  if (selectMode) {
    selectBar.style.display = '';
    refreshBtn.style.display = 'none';
    bundleBtn.style.display  = 'none';
    exportBtn.style.display  = 'none';
    importBtn.style.display  = 'none';
    selectBtn.style.display  = 'none';

    const removeBtn = document.getElementById('wfm-panel-remove-selected');
    removeBtn.textContent = `Remove (${selectedSlugs.size})`;
    removeBtn.disabled = selectedSlugs.size === 0;

    body.innerHTML = slugs.map(slug => {
      const item    = list[slug];
      const checked = selectedSlugs.has(slug);
      return `
        <div class="wfm-panel-wl-row wfm-panel-wl-selectable ${checked ? 'wfm-panel-wl-selected' : ''}" data-slug="${slug}">
          <input type="checkbox" class="wfm-panel-wl-check" ${checked ? 'checked' : ''} data-slug="${slug}">
          <span class="wfm-panel-wl-name">${esc(item.name)}</span>
          <span class="wfm-panel-wl-price">${item.lastPrice}p</span>
        </div>`;
    }).join('');

    body.querySelectorAll('.wfm-panel-wl-row').forEach(row => {
      row.addEventListener('click', () => {
        const s = row.dataset.slug;
        if (selectedSlugs.has(s)) selectedSlugs.delete(s); else selectedSlugs.add(s);
        renderSidebar();
      });
    });

    document.getElementById('wfm-panel-select-all').onclick = () => {
      if (selectedSlugs.size === slugs.length) selectedSlugs.clear();
      else slugs.forEach(s => selectedSlugs.add(s));
      renderSidebar();
    };

    removeBtn.onclick = async () => {
      const list2 = await getWatchlist();
      selectedSlugs.forEach(s => delete list2[s]);
      await saveWatchlist(list2);
      const wasWatchingRemoved = selectedSlugs.has(currentSlug);
      selectedSlugs.clear();
      selectMode = false;
      if (wasWatchingRemoved) {
        const watchBtn = document.getElementById('wfm-panel-watch-btn');
        if (watchBtn) {
          watchBtn.classList.remove('active');
          watchBtn.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><polygon points="8,2 10,6 14,6.5 11,9.5 11.8,14 8,11.8 4.2,14 5,9.5 2,6.5 6,6"/></svg> Watch`;
        }
      }
      renderSidebar();
    };

    document.getElementById('wfm-panel-select-cancel').onclick = () => {
      selectMode = false;
      selectedSlugs.clear();
      renderSidebar();
    };
    return;
  }

  selectBar.style.display = 'none';
  selectBtn.onclick = () => { selectMode = true; renderSidebar(); };

  body.innerHTML = slugs.map(slug => {
    const item    = list[slug];
    const diff    = item.lastPrice - item.priceAtAdd;
    const diffPct = item.priceAtAdd ? Math.round((diff / item.priceAtAdd) * 100) : 0;
    const diffStr = diff === 0 ? '' : diff > 0
      ? `<span class="wfm-panel-wl-up">▲${diff}p (${diffPct}%)</span>`
      : `<span class="wfm-panel-wl-down">▼${Math.abs(diff)}p (${Math.abs(diffPct)}%)</span>`;
    const isActive    = slug === currentSlug;
    const hasAlerts   = item.alert?.below != null || item.alert?.above != null || item.alert?.dpp != null;
    const isPrime     = slug.includes('prime');

    return `
      <div class="wfm-panel-wl-row ${isActive ? 'wfm-panel-wl-active' : ''}" data-slug="${slug}">
        <div class="wfm-panel-wl-name-row">
          <span class="wfm-panel-wl-name">${esc(item.name)}</span>
          ${hasAlerts ? '<span class="wfm-panel-wl-alert-dot" title="Alert set">🔔</span>' : ''}
        </div>
        <div class="wfm-panel-wl-prices">
          <span class="wfm-panel-wl-price">${item.lastPrice}p</span>
          ${diffStr}
        </div>
        <div class="wfm-panel-wl-alerts">
          <label class="wfm-panel-wl-alert-label wfm-panel-wl-alert-below" data-tooltip="Alert when the cheapest live sell order drops to this or below — what you'd pay to buy now">
            Below
            <input class="wfm-panel-wl-alert-input" type="number" min="1" placeholder="—"
              value="${item.alert?.below ?? ''}" data-slug="${slug}" data-dir="below">
          </label>
          <label class="wfm-panel-wl-alert-label" data-tooltip="Alert when the priciest live buy order rises to this or above — what you'd get selling now">
            Above
            <input class="wfm-panel-wl-alert-input" type="number" min="1" placeholder="—"
              value="${item.alert?.above ?? ''}" data-slug="${slug}" data-dir="above">
          </label>
          ${isPrime ? `
          <label class="wfm-panel-wl-alert-label wfm-panel-wl-alert-dpp" data-tooltip="Notify when a seller lists this at ≥ this many ducats per platinum">
            D/p
            <input class="wfm-panel-wl-alert-input" type="number" min="1" step="0.5" placeholder="—"
              value="${item.alert?.dpp ?? ''}" data-slug="${slug}" data-dir="dpp">
          </label>` : ''}
        </div>
        <div class="wfm-panel-wl-row-actions">
          <button class="wfm-panel-wl-remove" data-slug="${slug}" title="Remove from watchlist">✕</button>
        </div>
      </div>`;
  }).join('');

  body.querySelectorAll('.wfm-panel-wl-row').forEach(row => {
    row.addEventListener('click', e => {
      if (e.target.closest('.wfm-panel-wl-alert-input, .wfm-panel-wl-remove')) return;
      const input = document.getElementById('wfm-panel-search');
      input.value = list[row.dataset.slug]?.name ?? '';
      navigateTo(row.dataset.slug);
    });
  });

  body.querySelectorAll('.wfm-panel-wl-alert-input').forEach(input => {
    input.addEventListener('change', async () => {
      const list2 = await getWatchlist();
      const { slug, dir } = input.dataset;
      if (!list2[slug]) return;
      list2[slug].alert = list2[slug].alert ?? {};
      list2[slug].alert[dir] = input.value ? Number(input.value) : null;
      await saveWatchlist(list2);
      renderSidebar();
    });
    input.addEventListener('click', e => e.stopPropagation());
  });

  body.querySelectorAll('.wfm-panel-wl-remove').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const list2 = await getWatchlist();
      delete list2[btn.dataset.slug];
      await saveWatchlist(list2);
      if (btn.dataset.slug === currentSlug) {
        const watchBtn = document.getElementById('wfm-panel-watch-btn');
        if (watchBtn) {
          watchBtn.classList.remove('active');
          watchBtn.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><polygon points="8,2 10,6 14,6.5 11,9.5 11.8,14 8,11.8 4.2,14 5,9.5 2,6.5 6,6"/></svg> Watch`;
        }
      }
      renderSidebar();
    });
  });

  refreshBtn.onclick = async () => {
    await browser.runtime.sendMessage({ type: 'CHECK_NOW' });
    setTimeout(renderSidebar, 500);
  };
}

// ── Bundle deals (multi-item seller matching) ─────────────────────────────────

async function showBundleDeals() {
  // Switch views before awaiting storage, so an older item or Bundle cannot
  // render while the watchlist is still loading.
  const requestId = ++navigationId;
  bundleController?.abort();
  const controller = new AbortController();
  bundleController = controller;
  disposeItemLifecycle?.();
  disposeItemLifecycle = null;
  currentSlug = null;
  const content = document.getElementById('wfm-panel-content');
  const isCurrent = () => requestId === navigationId && !controller.signal.aborted;
  document.querySelectorAll('.wfm-panel-wl-row').forEach(row => {
    row.classList.toggle('wfm-panel-wl-active', false);
  });
  content.innerHTML = '<div class="wfm-panel-loading">Loading Bundle deals…</div>';

  try {
    const list = await getWatchlist();
    if (!isCurrent()) return;
    const slugs = Object.keys(list);
    if (slugs.length < 2) {
      content.innerHTML = '<div class="wfm-panel-bundle-empty">Add at least 2 items to the watchlist to find Bundle deals.</div>';
      return;
    }

    const head = sub => `
      <div class="wfm-panel-bundle-head">
        <h2 class="wfm-panel-bundle-title">⚖ Bundle deals</h2>
        <span class="wfm-panel-bundle-sub">${sub}</span>
      </div>`;

    content.innerHTML = `
      <div class="wfm-panel-bundle">
        ${head(`Scanning ${slugs.length} watchlist items for sellers with 2+…`)}
        <div class="wfm-panel-bundle-loading">Loading live orders…</div>
      </div>`;

    const entries = await Promise.all(slugs.map(async slug => {
      const orders = await fetchOrders(slug, controller.signal);
      return [slug, { name: list[slug]?.name || slug, orders }];
    }));
    if (!isCurrent()) return;
    const groups = groupBundleDeals(Object.fromEntries(entries), { statuses: ['online', 'ingame'] });

    if (!groups.length) {
      content.innerHTML = `
        <div class="wfm-panel-bundle">
          ${head(`Online / in-game sellers holding 2+ of your ${slugs.length} watchlist items`)}
          <div class="wfm-panel-bundle-empty">No seller currently has 2+ of your watchlist items online.<br>Try again later, or add more items to the watchlist.</div>
        </div>`;
      return;
    }

    const statusBadge = s =>
      `<span class="wfm-panel-bundle-status ${s}">${s === 'ingame' ? 'In-game' : 'Online'}</span>`;

    content.innerHTML = `
      <div class="wfm-panel-bundle">
        ${head(`${groups.length} seller${groups.length > 1 ? 's' : ''} holding 2+ of your ${slugs.length} watchlist items`)}
        <div class="wfm-panel-bundle-list">
          ${groups.map((g, gi) => `
            <div class="wfm-panel-bundle-seller">
              <div class="wfm-panel-bundle-seller-head">
                <span class="wfm-panel-bundle-seller-name">${esc(g.ingameName)}</span>
                ${statusBadge(g.status)}
                <span class="wfm-panel-bundle-rep" title="Seller reputation">★ ${g.reputation}</span>
                <span class="wfm-panel-bundle-count">${g.items.length} items · ${g.total}p</span>
                <button class="wfm-panel-bundle-copy" data-gi="${gi}" data-tooltip="Copy a ready-to-paste trade-chat whisper for all ${g.items.length} items">⧉ Copy whisper</button>
              </div>
              <div class="wfm-panel-bundle-items">
                ${[...g.items].sort((a, b) => a.platinum - b.platinum).map(i => `
                  <div class="wfm-panel-bundle-item" data-slug="${i.slug}">
                    <span class="wfm-panel-bundle-item-name">${esc(i.name)}</span>
                    <span class="wfm-panel-bundle-item-price">${i.platinum}p</span>
                  </div>`).join('')}
              </div>
            </div>`).join('')}
        </div>
      </div>`;

    content.querySelectorAll('.wfm-panel-bundle-item').forEach(el =>
      el.addEventListener('click', () => {
        const input = document.getElementById('wfm-panel-search');
        if (input) input.value = list[el.dataset.slug]?.name ?? '';
        navigateTo(el.dataset.slug);
      })
    );

    // Copy a full, ready-to-paste warframe.market whisper (all items + total).
    content.querySelectorAll('.wfm-panel-bundle-copy').forEach(btn =>
      btn.addEventListener('click', () => {
        const whisper = buildBundleWhisper(groups[+btn.dataset.gi]);
        navigator.clipboard?.writeText(whisper).then(() => {
          btn.textContent = 'Copied ✓';
          btn.classList.add('wfm-panel-bundle-copied');
          setTimeout(() => { btn.textContent = '⧉ Copy whisper'; btn.classList.remove('wfm-panel-bundle-copied'); }, 1400);
        }).catch(() => {});
      })
    );
  } catch (error) {
    if (isCurrent()) content.innerHTML = '<div class="wfm-panel-error">Failed to load Bundle deals.</div>';
  } finally {
    if (bundleController === controller) bundleController = null;
  }
}

// ── Arbitrage ─────────────────────────────────────────────────────────────────

async function loadArbitrage(slug, statsData) {
  const zone = document.getElementById('wfm-panel-arb-zone');
  if (!zone) return;
  zone.innerHTML = `
    <div class="wfm-ph-arb-section" style="margin:0 24px 16px">
      <div class="wfm-ph-arb-header">
        <span class="wfm-ph-arb-title">ARBITRAGE · SET vs PARTS</span>
        <span class="wfm-ph-arb-loading">Loading…</span>
      </div>
    </div>`;

  const { parts, complete: metadataComplete } = await fetchItemParts(slug);
  if (currentSlug !== slug) return;
  if (!parts.length && metadataComplete) { zone.innerHTML = ''; return; }

  const setDays = statsData.closed?.['90days'] ?? [];
  const setLast = setDays[setDays.length - 1];
  const rawSetPrice = setLast?.wa_price ?? setLast?.avg_price;
  const setPrice = typeof rawSetPrice === 'number' && Number.isFinite(rawSetPrice) && Math.round(rawSetPrice) > 0
    ? Math.round(rawSetPrice) : null;

  const results = await Promise.all(parts.map(async p => ({
    name: p.i18n?.en?.name ?? p.slug,
    slug: p.slug,
    qty: p.qty,
    price: await fetchPartPrice(p.slug),
    ducats: Number.isFinite(p.ducats) && p.ducats >= 0 ? p.ducats : null,
  })));
  if (currentSlug !== slug) return;

  const pricesComplete = results.every(p => p.price !== null);
  const comparisonComplete = metadataComplete && pricesComplete && setPrice !== null;
  const partsTotal = comparisonComplete ? results.reduce((sum, p) => sum + p.price * p.qty, 0) : null;
  const ducatsComplete = comparisonComplete && results.every(p => p.ducats !== null);
  const ducatsTotal = ducatsComplete ? results.reduce((sum, p) => sum + p.ducats * p.qty, 0) : null;

  let recommendation = '<span class="wfm-ph-arb-neutral">Incomplete data — comparison unavailable</span>';
  if (comparisonComplete) {
    const diff = partsTotal - setPrice;
    const diffPct = Math.round(Math.abs(diff / setPrice) * 100);
    if (diffPct < 5) {
      recommendation = '<span class="wfm-ph-arb-neutral">≈ Fair — no significant difference (historical prices)</span>';
    } else if (diff < 0) {
      recommendation = `<span class="wfm-ph-arb-buy">Buy parts separately → estimated savings <b>${Math.abs(diff)}p</b> (${diffPct}%; historical prices)</span>`;
    } else {
      recommendation = `<span class="wfm-ph-arb-sell">Buy set, sell parts → estimated profit <b>+${diff}p</b> (${diffPct}%; historical prices)</span>`;
    }
  }

  const rows = results.map(p => `
    <div class="wfm-ph-arb-row">
      <button class="wfm-ph-arb-name wfm-ph-arb-name-btn" data-slug="${esc(p.slug)}">${esc(p.name)}${p.qty == null ? ` <span class="wfm-ph-arb-qty">×?</span>` : p.qty > 1 ? ` <span class="wfm-ph-arb-qty">×${p.qty}</span>` : ''}</button>
      <span class="wfm-ph-arb-ducats">${p.ducats != null && p.qty != null && p.ducats > 0 ? `${DUCAT_SVG}${p.ducats * p.qty}` : ''}</span>
      <span class="wfm-ph-arb-price">${p.price != null && p.qty != null ? `${p.price * p.qty}p` : '—'}</span>
    </div>`).join('');

  zone.innerHTML = `
    <div class="wfm-ph-arb-section" style="margin:0 24px 16px">
      <div class="wfm-ph-arb-header">
        <span class="wfm-ph-arb-title">ARBITRAGE · SET vs PARTS</span>
      </div>
      <div class="wfm-ph-arb-rows">${rows}</div>
      <div class="wfm-ph-arb-rec">Estimates based on historical prices, not current offers.</div>
      <div class="wfm-ph-arb-summary">
        <div class="wfm-ph-arb-totals">
          <span>Parts total <b class="wfm-ph-arb-num">${partsTotal != null ? `${partsTotal}p` : '—'}</b></span>
          <span class="wfm-ph-arb-sep">vs</span>
          <span>Set price <b class="wfm-ph-arb-num">${setPrice != null ? `${setPrice}p` : '—'}</b></span>
          ${ducatsTotal > 0 ? `<span class="wfm-ph-arb-sep">·</span><span class="wfm-ph-arb-ducats-total">${DUCAT_SVG} ${ducatsTotal}d total</span>` : ''}
        </div>
        <div class="wfm-ph-arb-rec">${recommendation}</div>
      </div>
    </div>`;
  zone.querySelectorAll('.wfm-ph-arb-name-btn').forEach(btn => {
    btn.addEventListener('click', () => navigateTo(btn.dataset.slug));
  });
}
