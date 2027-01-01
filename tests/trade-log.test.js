const fs = require('fs');
const path = require('path');
const TradeLog = require('../trade-log');

const typed = { name: 'Frost Prime Set', slug: 'frost_prime_set', quantity: '2', buyPrice: '40', sellPrice: '55', date: '2026-12-30' };
const trade = (date, buyPrice, sellPrice, quantity = 1, addedAt = 0, name = 'X') =>
  ({ id: `${date}-${addedAt}`, name, slug: null, quantity, buyPrice, sellPrice, date, addedAt });

let store;
beforeEach(() => {
  store = {};
  browser.storage.local.get.mockImplementation(async key => ({ [key]: store[key] }));
  browser.storage.local.set.mockImplementation(async data => { Object.assign(store, structuredClone(data)); });
});

describe('parseTrade', () => {
  const parse = changes => TradeLog.parseTrade({ ...typed, ...changes }, '2026-12-31');

  test('turns the typed text into a trade', () => {
    expect(parse()).toEqual({ name: 'Frost Prime Set', slug: 'frost_prime_set', quantity: 2, buyPrice: 40, sellPrice: 55, date: '2026-12-30' });
  });

  test('accepts an item that is not on the market, a price of 0 and today', () => {
    expect(parse({ slug: undefined, buyPrice: '0', date: '2026-12-31' })).toMatchObject({ slug: null, buyPrice: 0, date: '2026-12-31' });
  });

  test.each([
    [{ name: '  ' }, 'Item'],
    [{ quantity: '1.5' }, 'Quantity'],
    [{ quantity: '0' }, 'Quantity'],
    [{ buyPrice: '' }, 'Buy price'],
    [{ sellPrice: '' }, 'Sell price'],
    [{ sellPrice: '-1' }, 'Sell price'],
    [{ date: '' }, 'Date'],
    [{ date: '2026-02-30' }, 'Date'],
    [{ date: '2027-01-01' }, 'future'],
  ])('rejects %j', (changes, message) => {
    expect(() => parse(changes)).toThrow(message);
  });
});

describe('storage', () => {
  test('trades added at once are all kept, and the portfolio is left alone', async () => {
    store.portfolio = [{ id: 'owned' }];
    await Promise.all([TradeLog.add(typed), TradeLog.add({ ...typed, name: 'Other' })]);
    expect((await TradeLog.load()).map(t => t.name)).toEqual(['Frost Prime Set', 'Other']);
    expect(store.portfolio).toEqual([{ id: 'owned' }]);
  });

  test('removes only the chosen trade', async () => {
    const first = await TradeLog.add(typed);
    const second = await TradeLog.add(typed);
    await TradeLog.remove(first.id);
    expect((await TradeLog.load()).map(t => t.id)).toEqual([second.id]);
  });

  test('an invalid trade is not stored', async () => {
    await expect(TradeLog.add({ ...typed, quantity: '' })).rejects.toThrow('Quantity');
    expect(await TradeLog.load()).toEqual([]);
  });
});

describe('summarize and filterTrades', () => {
  const trades = [trade('2026-12-20', 10, 5, 2, 3), trade('2026-12-01', 10, 30, 1, 4), trade('2026-12-20', 1, 2, 1, 1)];

  test('P&L per trade and a running total in date order, then in logging order', () => {
    const { rows, total } = TradeLog.summarize(trades);
    expect(rows.map(r => [r.date, r.pnl, r.runningTotal])).toEqual([
      ['2026-12-01', 20, 20], ['2026-12-20', 1, 21], ['2026-12-20', -10, 11],
    ]);
    expect(total).toBe(11);
  });

  test('decimal prices do not drift', () => {
    expect(TradeLog.summarize([trade('2026-12-01', 0, 0.1), trade('2026-12-02', 0, 0.2)]).total).toBe(0.3);
  });

  test('both ends of the date range are included', () => {
    const days = f => TradeLog.filterTrades(trades, f).map(t => t.date);
    expect(days({ from: '2026-12-20', to: '2026-12-20' })).toEqual(['2026-12-20', '2026-12-20']);
    expect(days({ to: '2026-12-19' })).toEqual(['2026-12-01']);
    expect(days({ matches: () => false })).toEqual([]);
  });

  test('CSV rows follow the header', () => {
    const rows = TradeLog.toCSVRows(TradeLog.summarize([trade('2026-12-01', 10, 30, 2)]).rows);
    expect(rows).toEqual([
      ['date', 'item', 'slug', 'quantity', 'buy_price', 'sell_price', 'pnl', 'running_total'],
      ['2026-12-01', 'X', '', 2, 10, 30, 40, 40],
    ]);
  });
});

test('both release ZIPs ship every script the panel loads', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const scripts = [...read('panel.html').matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
  const copies = read('.github/workflows/release.yml').match(/ cp [\s\S]*?dist\/(chrome|firefox)\/\s/g);
  expect(copies).toHaveLength(2);
  for (const copy of copies) expect(copy.split(/\s+/)).toEqual(expect.arrayContaining(scripts));
});
