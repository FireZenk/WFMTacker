/* WFM Tracker — portfolio of owned items (shared by content script and panel).
   Kept apart from the watchlist: its own storage keys and its own prices. */
(function (root) {
  'use strict';

  const KEY       = 'portfolio';       // array of purchases
  const PRICE_KEY = 'portfolioPrices'; // { "slug|rank": { price, at } }
  const PRICE_TTL = 30 * 60 * 1000;
  const NOTES_MAX = 500;
  const ADD_PAUSE = 1000; // longer than a double click

  const priceKey = (slug, rank) => `${slug}|${rank ?? ''}`;

  async function load() {
    const list = (await browser.storage.local.get(KEY))[KEY];
    return Array.isArray(list) ? list : [];
  }

  async function loadPrices() {
    return (await browser.storage.local.get(PRICE_KEY))[PRICE_KEY] ?? {};
  }

  // Writes from this page run one at a time, so two quick clicks never lose one.
  let queue = Promise.resolve();
  function serialize(task) {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  }

  // Validates what was typed. Buy price is per unit; 0 is valid (farmed items).
  function parseFields({ quantity, buyPrice, notes = '' }) {
    const num = v => String(v ?? '').trim() === '' ? NaN : Number(v);
    const qty = num(quantity), buy = num(buyPrice);
    if (!Number.isSafeInteger(qty) || qty < 1) throw new Error('Quantity must be a whole number, 1 or more.');
    if (!Number.isFinite(buy) || buy < 0) throw new Error('Buy price must be a number, 0 or more.');
    return { quantity: qty, buyPrice: buy, notes: String(notes).trim().slice(0, NOTES_MAX) };
  }

  // Every purchase is its own entry: the same item bought twice keeps both prices.
  function add({ slug, name, rank = null, ...fields }) {
    return serialize(async () => {
      const entry = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        slug, name, rank, addedAt: Date.now(),
        ...parseFields(fields),
      };
      await browser.storage.local.set({ [KEY]: [...await load(), entry] });
      return entry;
    });
  }

  function remove(id) {
    return serialize(async () => {
      await browser.storage.local.set({ [KEY]: (await load()).filter(e => e.id !== id) });
    });
  }

  // Latest closed price of that exact rank: 90-day data, else the last 48 hours.
  // Weighted average, as the watchlist and arbitrage use. null when there is none.
  function priceFor(closed, rank = null) {
    for (const range of ['90days', '48hours']) {
      const last = (closed?.[range] ?? []).filter(d => (d.mod_rank ?? null) === rank).at(-1);
      const price = Math.round(last?.wa_price ?? last?.avg_price ?? 0);
      if (price > 0) return price;
    }
    return null;
  }

  // P&L = (current price − buy price) × quantity. Entries without a current
  // price are listed but left out of every total, so the totals stay comparable.
  function summarize(entries, prices) {
    const totals = { value: 0, cost: 0, pnl: 0, unpriced: 0 };
    const rows = entries.map(entry => {
      const price = prices[priceKey(entry.slug, entry.rank)]?.price ?? null;
      if (price === null) {
        totals.unpriced++;
        return { ...entry, price, value: null, pnl: null };
      }
      const value = price * entry.quantity;
      const pnl   = (price - entry.buyPrice) * entry.quantity;
      totals.value += value;
      totals.cost  += entry.buyPrice * entry.quantity;
      totals.pnl   += pnl;
      return { ...entry, price, value, pnl };
    });
    return { rows, ...totals };
  }

  const isStale = (cached, now = Date.now()) => !cached || now - cached.at >= PRICE_TTL;

  // Downloads the statistics of each item with a stale price (all of them with
  // `force`) and stores the result. A failed download keeps the previous price.
  async function refreshPrices(entries, fetchClosed, { force = false, now = Date.now() } = {}) {
    const cached = await loadPrices();
    const wanted = entries.filter(e => force || isStale(cached[priceKey(e.slug, e.rank)], now));
    const fresh  = {};
    let failed   = 0;

    await Promise.all([...new Set(wanted.map(e => e.slug))].map(async slug => {
      try {
        const closed = await fetchClosed(slug);
        for (const e of wanted) {
          if (e.slug === slug) fresh[priceKey(slug, e.rank)] = { price: priceFor(closed, e.rank), at: now };
        }
      } catch { failed++; }
    }));

    return serialize(async () => {
      const all = { ...await loadPrices(), ...fresh };
      // Drop prices of items no longer owned.
      const owned  = new Set((await load()).map(e => priceKey(e.slug, e.rank)));
      const prices = Object.fromEntries(Object.entries(all).filter(([k]) => owned.has(k)));
      // Only a cache: if it cannot be written, the downloaded prices still show.
      if (wanted.length) await browser.storage.local.set({ [PRICE_KEY]: prices }).catch(() => {});
      return { prices, failed };
    });
  }

  // The "add to portfolio" form of an item view. It saves the item and mod rank it
  // was opened with, the ones its prefilled price belongs to; the view closes it
  // when another rank is selected.
  function mountAddForm(container, { item, price }) {
    container.innerHTML = `
      <form class="wfm-pf-form" novalidate>
        <span class="wfm-pf-rank-label"></span>
        <label>Quantity <input name="quantity" type="number" min="1" step="1" value="1"></label>
        <label>Buy price (each) <input name="buyPrice" type="number" min="0" step="any" value="${price > 0 ? Number(price) : ''}"></label>
        <label class="wfm-pf-form-notes">Notes <input name="notes" type="text" maxlength="${NOTES_MAX}" placeholder="Optional"></label>
        <button type="submit" class="wfm-pf-btn">Add</button>
        <button type="button" class="wfm-pf-btn wfm-pf-cancel">Close</button>
        <span class="wfm-pf-msg" role="status"></span>
      </form>`;
    const form = container.querySelector('form');
    const msg  = container.querySelector('.wfm-pf-msg');
    const submit = form.querySelector('[type="submit"]');
    container.querySelector('.wfm-pf-rank-label').textContent = item.rankText ? `Rank: ${item.rankText}` : '';
    container.querySelector('.wfm-pf-cancel').addEventListener('click', () => { container.innerHTML = ''; });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      let pause = 0;
      try {
        const { quantity, buyPrice, notes } = form.elements;
        const entry = await add({ slug: item.slug, name: item.name, rank: item.rank,
          quantity: quantity.value, buyPrice: buyPrice.value, notes: notes.value });
        msg.textContent = `Added ${entry.quantity} × ${entry.name}${item.rankText ? ` (${item.rankText})` : ''} at ${entry.buyPrice}p.`;
        notes.value = '';
        // Saving is faster than a double click: its second click would add it again.
        pause = ADD_PAUSE;
      } catch (error) {
        msg.textContent = error.message;
      } finally {
        if (pause) setTimeout(() => { submit.disabled = false; }, pause);
        else submit.disabled = false;
      }
    });
  }

  const api = { ADD_PAUSE, serialize, mountAddForm, load, loadPrices, add, remove, parseFields, priceKey, priceFor, summarize, isStale, refreshPrices };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Portfolio = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
