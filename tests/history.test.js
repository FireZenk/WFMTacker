const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(storage = {}) {
  const context = vm.createContext({ VaultUtils: {}, MarketAPI: {}, browser: { storage: { local: storage } } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'shared.js'), 'utf8') +
    ';globalThis.h = { mergeDailyHistory, sliceByDays, rangeCoverage, rangeNote, archiveDailyHistory, shortRangeView, LONG_RANGE_DAYS, HISTORY_MAX_ITEMS };', context);
  return context.h;
}

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 1, 12);           // "today": 1 Dec 2026, midday
// A daily entry `ago` days before today (1 = yesterday, the API's last closed day).
const day = (ago, price = 1, rank) => ({
  datetime: new Date(Date.UTC(2026, 11, 1) - ago * DAY).toISOString(),
  avg_price: price, mod_rank: rank, id: 'drop-me',
});
const days = (from, to, price) => Array.from({ length: from - to + 1 }, (_, i) => day(from - i, price));

describe('mergeDailyHistory', () => {
  const { mergeDailyHistory } = load();

  test('keeps older stored days and lets fresh data win on overlap', () => {
    const merged = mergeDailyHistory(days(170, 71, 1), days(90, 1, 2), NOW);
    expect(merged).toHaveLength(170);
    expect(merged[0].avg_price).toBe(1);
    expect(merged.at(-90).avg_price).toBe(2);
  });

  test('keeps one entry per mod rank on the same day', () => {
    expect(mergeDailyHistory([day(1, 1, 0)], [day(1, 5, 10)], NOW)).toHaveLength(2);
  });

  test('drops entries older than a year from today, even with no fresh data', () => {
    expect(mergeDailyHistory([day(400), day(10)], [], NOW)).toHaveLength(1);
    expect(mergeDailyHistory([day(10)], [], NOW)[0]).not.toHaveProperty('id');
  });

  test('ignores entries without a valid date', () => {
    expect(mergeDailyHistory([{ avg_price: 1 }, { datetime: 'nope' }], [], NOW)).toEqual([]);
  });
});

describe('range slicing', () => {
  const { sliceByDays, rangeCoverage, LONG_RANGE_DAYS } = load();
  const year = days(365, 1);

  test('6 months and 1 year count back from today', () => {
    expect(sliceByDays(year, LONG_RANGE_DAYS['180days'], NOW)).toHaveLength(180);
    expect(sliceByDays(year, LONG_RANGE_DAYS['365days'], NOW)).toHaveLength(365);
  });

  test('old history is not shown as if it were recent', () => {
    // Archive from 300 to 120 days ago: 6 months only keeps what is inside it.
    const pts = sliceByDays(days(300, 120), 180, NOW);
    expect(pts).toHaveLength(61);
    // Days 119..2 have no data (118); yesterday is never counted as missing.
    expect(rangeCoverage(pts, 180, NOW)).toEqual({ shown: 180, missing: 118 });
  });

  test("yesterday's day not yet published is not reported as missing", () => {
    const justAfterMidnight = Date.UTC(2026, 11, 2, 0, 10);  // last entry is 30 Nov
    expect(rangeCoverage(days(365, 1), 180, justAfterMidnight).missing).toBe(0);
  });

  test('items with less data than the range report how much is shown', () => {
    const short = days(90, 1);
    expect(sliceByDays(short, 365, NOW)).toHaveLength(90);
    expect(rangeCoverage(short, 365, NOW)).toEqual({ shown: 90, missing: 0 });
  });

  test('gaps in the archive are counted as missing days', () => {
    const gappy = [...days(365, 200), ...days(90, 1)];
    expect(rangeCoverage(gappy, 365, NOW)).toEqual({ shown: 365, missing: 109 });
  });

  test('a complete range has nothing missing', () => {
    expect(rangeCoverage(year, 365, NOW)).toEqual({ shown: 365, missing: 0 });
  });
});

describe('rangeNote', () => {
  const { rangeNote } = load();

  test('says how many days are shown and how many are missing', () => {
    expect(rangeNote(days(90, 1), 180, NOW)).toMatch(/^Showing 90 of 180 days\./);
    expect(rangeNote([...days(365, 200), ...days(90, 1)], 365, NOW)).toBe('No data for 109 days in this range.');
    expect(rangeNote(days(365, 1), 365, NOW)).toBe('');
    expect(rangeNote([], 180, NOW)).toMatch(/^No stored history/);
  });
});

describe('archiveDailyHistory', () => {
  function memoryStorage(initial = {}) {
    const data = { ...initial };
    return {
      data,
      get: async keys => Object.fromEntries([keys].flat().filter(k => k in data).map(k => [k, data[k]])),
      set: async obj => { Object.assign(data, obj); },
      remove: async keys => { [keys].flat().forEach(k => delete data[k]); },
    };
  }

  test('stores the merged history per item', async () => {
    const storage = memoryStorage({ 'history:ash_prime_set': [day(2)] });
    const { archiveDailyHistory } = load(storage);
    const merged = await archiveDailyHistory('ash_prime_set', [day(1, 2)], NOW);
    expect(merged).toHaveLength(2);
    expect(storage.data['history:ash_prime_set']).toHaveLength(2);
    expect(storage.data.historyIndex).toEqual({ ash_prime_set: NOW });
  });

  test('keeps only the most recently opened items', async () => {
    const storage = memoryStorage();
    const { archiveDailyHistory, HISTORY_MAX_ITEMS } = load(storage);
    for (let i = 0; i <= HISTORY_MAX_ITEMS; i++) await archiveDailyHistory(`item${i}`, [day(1)], NOW + i);
    expect(Object.keys(storage.data.historyIndex)).toHaveLength(HISTORY_MAX_ITEMS);
    expect(storage.data['history:item0']).toBeUndefined();
    expect(storage.data[`history:item${HISTORY_MAX_ITEMS}`]).toHaveLength(1);
  });

  test('falls back to the fresh data when storage fails (e.g. quota)', async () => {
    const storage = memoryStorage();
    storage.set = async () => { throw new Error('QUOTA_BYTES quota exceeded'); };
    const { archiveDailyHistory } = load(storage);
    const fresh = [day(1)];
    expect(await archiveDailyHistory('x', fresh, NOW)).toBe(fresh);
  });
});

describe('shortRangeView', () => {
  const { shortRangeView } = load();
  const d90 = days(90, 1), h48 = days(2, 1), fc = { slope: 1 };

  test('shows the selected range, with the forecast only on 90 days', () => {
    expect(shortRangeView('90days', d90, h48, fc)).toEqual({ pts: d90, fd: fc, note: '' });
    expect(shortRangeView('48hours', d90, h48, fc)).toEqual({ pts: h48, fd: null, note: '' });
  });

  test('falls back to 48 hours when there is no 90-day data, and says so', () => {
    const view = shortRangeView('90days', [], h48, fc);
    expect(view.pts).toBe(h48);
    expect(view.fd).toBeNull();
    expect(view.note).toMatch(/No 90-day data.*48 hours/);
  });

  test('falls back to 90 days when there is no 48-hour data, and says so', () => {
    const view = shortRangeView('48hours', d90, [], fc);
    expect(view.pts).toBe(d90);
    expect(view.fd).toBeNull();
    expect(view.note).toMatch(/No 48-hour data.*90 days/);
  });

  test('stays empty when neither range has data', () => {
    expect(shortRangeView('90days', [], [], fc)).toEqual({ pts: [], fd: fc, note: '' });
  });
});
