/* WFM Tracker — log of completed trades (panel).
   Only what the user typed: no market prices. Kept apart from the portfolio. */
(function (root) {
  'use strict';

  const Portfolio = root.Portfolio ?? require('./portfolio');

  const KEY      = 'tradeLog'; // array of completed trades
  const NAME_MAX = 120;

  async function load() {
    const list = (await browser.storage.local.get(KEY))[KEY];
    return Array.isArray(list) ? list : [];
  }

  // Calendar day of the user, as <input type="date"> uses it: "2026-12-31".
  function localDay(date = new Date()) {
    const two = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  }

  function isDay(text) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    const date = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
  }

  // Validates what was typed. Prices are per unit; 0 is valid (farmed or given away).
  function parseTrade({ name, slug = null, quantity, buyPrice, sellPrice, date }, today = localDay()) {
    const item = String(name ?? '').trim().slice(0, NAME_MAX);
    if (!item) throw new Error('Item is required.');
    const { quantity: qty, buyPrice: buy } = Portfolio.parseFields({ quantity, buyPrice });
    const sell = String(sellPrice ?? '').trim() === '' ? NaN : Number(sellPrice);
    if (!Number.isFinite(sell) || sell < 0) throw new Error('Sell price must be a number, 0 or more.');
    const day = String(date ?? '');
    if (!isDay(day)) throw new Error('Date is not valid.');
    if (day > today) throw new Error('Date cannot be in the future.');
    return { name: item, slug: slug || null, quantity: qty, buyPrice: buy, sellPrice: sell, date: day };
  }

  function add(fields) {
    return Portfolio.serialize(async () => {
      const trade = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        addedAt: Date.now(),
        ...parseTrade(fields),
      };
      await browser.storage.local.set({ [KEY]: [...await load(), trade] });
      return trade;
    });
  }

  function remove(id) {
    return Portfolio.serialize(async () => {
      await browser.storage.local.set({ [KEY]: (await load()).filter(t => t.id !== id) });
    });
  }

  // `matches(trade)` decides on the item; `from` and `to` are days, both included.
  function filterTrades(trades, { matches = () => true, from = '', to = '' } = {}) {
    return trades.filter(t => (!from || t.date >= from) && (!to || t.date <= to) && matches(t));
  }

  const cents = n => Math.round(n * 100) / 100;

  // Oldest first, each with its P&L and the running total up to it. Trades of the
  // same day keep the order they were logged in.
  function summarize(trades) {
    let total = 0;
    const rows = [...trades]
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.addedAt - b.addedAt))
      .map(t => {
        const pnl = cents((t.sellPrice - t.buyPrice) * t.quantity);
        total = cents(total + pnl);
        return { ...t, pnl, runningTotal: total };
      });
    return { rows, total };
  }

  function toCSVRows(rows) {
    return [
      ['date', 'item', 'slug', 'quantity', 'buy_price', 'sell_price', 'pnl', 'running_total'],
      ...rows.map(t => [t.date, t.name, t.slug ?? '', t.quantity, t.buyPrice, t.sellPrice, t.pnl, t.runningTotal]),
    ];
  }

  const api = { KEY, NAME_MAX, load, add, remove, parseTrade, filterTrades, summarize, toCSVRows, localDay };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TradeLog = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
