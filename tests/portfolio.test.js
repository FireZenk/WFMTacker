const Portfolio = require('../portfolio');

let store;
beforeEach(() => {
  store = {};
  browser.storage.local.get.mockImplementation(async key => (key in store ? { [key]: store[key] } : {}));
  browser.storage.local.set.mockImplementation(async data => { Object.assign(store, data); });
});

const item = (over = {}) => ({ slug: 'volt_prime_set', name: 'Volt Prime Set', quantity: '2', buyPrice: '40', ...over });
const closed = price => ({ '90days': [{ wa_price: price }] });

describe('add / remove', () => {
  test('persists in storage.local, one entry per purchase, watchlist untouched', async () => {
    store.watchlist = { a: {} };
    await Portfolio.add(item({ notes: '  from trade chat ' }));
    await Portfolio.add(item({ buyPrice: '50' }));
    expect(store.portfolio).toHaveLength(2);
    expect(store.portfolio[0]).toMatchObject({ slug: 'volt_prime_set', rank: null, quantity: 2, buyPrice: 40, notes: 'from trade chat' });
    expect(store.watchlist).toEqual({ a: {} });
  });

  test('simultaneous adds are all kept', async () => {
    await Promise.all([Portfolio.add(item()), Portfolio.add(item()), Portfolio.add(item())]);
    expect(store.portfolio).toHaveLength(3);
    expect(new Set(store.portfolio.map(e => e.id)).size).toBe(3);
  });

  test('remove drops only that entry', async () => {
    const first = await Portfolio.add(item());
    const second = await Portfolio.add(item());
    await Portfolio.remove(first.id);
    expect(store.portfolio.map(e => e.id)).toEqual([second.id]);
  });

  test.each([
    [{ quantity: '' }], [{ quantity: '0' }], [{ quantity: '1.5' }], [{ quantity: '-1' }],
    [{ buyPrice: '' }], [{ buyPrice: '-5' }], [{ buyPrice: 'abc' }],
  ])('rejects %j without writing', async over => {
    await expect(Portfolio.add(item(over))).rejects.toThrow(/must be/);
    expect(store.portfolio).toBeUndefined();
  });

  test('a buy price of 0 is valid', () => {
    expect(Portfolio.parseFields({ quantity: 1, buyPrice: 0 }).buyPrice).toBe(0);
  });
});

describe('priceFor', () => {
  const data = {
    '90days': [{ mod_rank: 0, wa_price: 10 }, { mod_rank: 5, wa_price: 90.4 }, { mod_rank: 0, avg_price: 12 }],
    '48hours': [{ mod_rank: 3, avg_price: 33 }],
  };
  test('uses the latest entry of the exact rank', () => {
    expect(Portfolio.priceFor(data, 0)).toBe(12);
    expect(Portfolio.priceFor(data, 5)).toBe(90);
  });
  test('falls back to 48h, and is null without data for the rank', () => {
    expect(Portfolio.priceFor(data, 3)).toBe(33);
    expect(Portfolio.priceFor(data, 10)).toBeNull();
    expect(Portfolio.priceFor(data, null)).toBeNull();
  });
});

describe('summarize', () => {
  test('P&L is (current − buy) × quantity; unpriced entries stay out of totals', () => {
    const entries = [
      { slug: 'a', rank: null, quantity: 3, buyPrice: 10 },
      { slug: 'b', rank: 5, quantity: 2, buyPrice: 50 },
      { slug: 'c', rank: null, quantity: 1, buyPrice: 999 },
    ];
    const s = Portfolio.summarize(entries, { 'a|': { price: 15 }, 'b|5': { price: 30 } });
    expect(s.rows.map(r => r.pnl)).toEqual([15, -40, null]);
    expect(s).toMatchObject({ value: 105, cost: 130, pnl: -25, unpriced: 1 });
  });
});

describe('mountAddForm', () => {
  function fakeContainer(values) {
    const nodes = {};
    const node = key => nodes[key] ??= { textContent: '', listeners: {}, disabled: false,
      addEventListener(type, fn) { this.listeners[type] = fn; }, querySelector: s => node(s) };
    const form = node('form');
    form.elements = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v }]));
    return { innerHTML: '', querySelector: node, node };
  }

  test('shows the rank it was opened with and saves that one', async () => {
    const box = fakeContainer({ quantity: '1', buyPrice: '122', notes: '' });
    const item = { slug: 'arcane_energize', name: 'Arcane Energize', rank: 5, rankText: 'R5 ★' };
    Portfolio.mountAddForm(box, { item, price: 122 });
    expect(box.node('.wfm-pf-rank-label').textContent).toBe('Rank: R5 ★');
    await box.node('form').listeners.submit({ preventDefault() {} });
    expect(store.portfolio[0]).toMatchObject({ rank: 5, buyPrice: 122 });
    expect(box.node('.wfm-pf-msg').textContent).toBe('Added 1 × Arcane Energize (R5 ★) at 122p.');
  });

  describe('repeated submits', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const open = values => {
      const box = fakeContainer(values);
      Portfolio.mountAddForm(box, { item: { slug: 'volt_prime_set', name: 'Volt Prime Set', rank: null }, price: 40 });
      return { box, submit: () => box.node('form').listeners.submit({ preventDefault() {} }) };
    };

    test('the second click of a double click does not add the purchase again', async () => {
      const { submit } = open({ quantity: '1', buyPrice: '40', notes: '' });
      await submit();
      jest.advanceTimersByTime(600);
      await submit();
      expect(store.portfolio).toHaveLength(1);
      jest.advanceTimersByTime(400);
      await submit();
      expect(store.portfolio).toHaveLength(2);
    });

    test('a rejected value can be corrected and sent right away', async () => {
      const { box, submit } = open({ quantity: '0', buyPrice: '40', notes: '' });
      await submit();
      expect(store.portfolio).toBeUndefined();
      box.node('form').elements.quantity.value = '2';
      await submit();
      expect(store.portfolio).toHaveLength(1);
    });
  });
});

describe('refreshPrices', () => {
  test('a failed cache write still returns the downloaded prices', async () => {
    await Portfolio.add(item());
    browser.storage.local.set.mockImplementation(async () => { throw new Error('QuotaExceeded'); });
    const res = await Portfolio.refreshPrices(store.portfolio, async () => closed(60), { now: 1 });
    expect(res.prices['volt_prime_set|']).toEqual({ price: 60, at: 1 });
  });

  test('fetches each slug once, skips fresh prices, force refetches', async () => {
    await Portfolio.add(item());
    await Portfolio.add(item());
    const fetchClosed = jest.fn(async () => closed(60));
    const first = await Portfolio.refreshPrices(store.portfolio, fetchClosed, { now: 1000 });
    expect(first.prices['volt_prime_set|']).toEqual({ price: 60, at: 1000 });
    await Portfolio.refreshPrices(store.portfolio, fetchClosed, { now: 2000 });
    expect(fetchClosed).toHaveBeenCalledTimes(1);
    await Portfolio.refreshPrices(store.portfolio, fetchClosed, { now: 2000, force: true });
    expect(fetchClosed).toHaveBeenCalledTimes(2);
  });

  test('a failed download keeps the previous price and is counted', async () => {
    await Portfolio.add(item());
    store.portfolioPrices = { 'volt_prime_set|': { price: 55, at: 0 }, 'gone|': { price: 1, at: 0 } };
    const res = await Portfolio.refreshPrices(store.portfolio, async () => { throw new Error('429'); }, { force: true });
    expect(res.failed).toBe(1);
    expect(res.prices).toEqual({ 'volt_prime_set|': { price: 55, at: 0 } });
  });
});
