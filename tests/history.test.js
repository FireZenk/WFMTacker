const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(storage) {
  const context = vm.createContext({ VaultUtils: {}, MarketAPI: {}, browser: { storage: { local: storage } } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'shared.js'), 'utf8') +
    ';globalThis.h = { mergeDailyHistory, sliceByDays, spanInDays, archiveDailyHistory, LONG_RANGE_DAYS };', context);
  return context.h;
}

const day = (n, price, rank) => ({
  datetime: new Date(Date.UTC(2026, 0, 1) + n * 86400000).toISOString(),
  avg_price: price, mod_rank: rank, id: 'drop-me',
});

describe('mergeDailyHistory', () => {
  const { mergeDailyHistory } = load({});

  test('keeps older stored days and lets fresh data win on overlap', () => {
    const stored = Array.from({ length: 100 }, (_, i) => day(i, 1));
    const fresh  = Array.from({ length: 90 },  (_, i) => day(i + 80, 2));
    const merged = mergeDailyHistory(stored, fresh);
    expect(merged).toHaveLength(170);
    expect(merged[0].avg_price).toBe(1);
    expect(merged[80].avg_price).toBe(2);
    expect(merged.at(-1).datetime).toBe(fresh.at(-1).datetime);
  });

  test('keeps one entry per mod rank on the same day', () => {
    expect(mergeDailyHistory([day(0, 1, 0)], [day(0, 5, 10)])).toHaveLength(2);
  });

  test('drops entries older than a year and unknown fields', () => {
    const merged = mergeDailyHistory([day(0, 1)], [day(400, 2)]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).not.toHaveProperty('id');
  });

  test('ignores entries without a valid date', () => {
    expect(mergeDailyHistory([{ avg_price: 1 }, { datetime: 'nope' }], [])).toEqual([]);
  });
});

describe('range slicing', () => {
  const { sliceByDays, spanInDays, LONG_RANGE_DAYS } = load({});
  const year = Array.from({ length: 366 }, (_, i) => day(i, 1));

  test('6 months and 1 year cover the requested days', () => {
    expect(spanInDays(sliceByDays(year, LONG_RANGE_DAYS['180days']))).toBe(180);
    expect(spanInDays(sliceByDays(year, LONG_RANGE_DAYS['365days']))).toBe(365);
  });

  test('items with less data show everything available', () => {
    const short = year.slice(-90);
    expect(sliceByDays(short, 365)).toHaveLength(90);
    expect(spanInDays(short)).toBe(90);
    expect(sliceByDays([], 180)).toEqual([]);
  });
});

describe('archiveDailyHistory', () => {
  test('stores the merged history per item', async () => {
    const saved = {};
    const { archiveDailyHistory } = load({
      get: async key => ({ [key]: [day(0, 1)] }),
      set: async obj => Object.assign(saved, obj),
    });
    const merged = await archiveDailyHistory('ash_prime_set', [day(1, 2)]);
    expect(merged).toHaveLength(2);
    expect(saved['history:ash_prime_set']).toHaveLength(2);
  });

  test('falls back to the fresh data when storage fails', async () => {
    const { archiveDailyHistory } = load({
      get: async () => { throw new Error('quota'); },
      set: async () => {},
    });
    const fresh = [day(0, 1)];
    expect(await archiveDailyHistory('x', fresh)).toBe(fresh);
  });
});
