const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ChartZoom = require('../chart-zoom');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const series = (n, step = DAY, price = i => 10 + i) => Array.from({ length: n }, (_, i) => ({
  datetime: new Date(Date.UTC(2026, 8, 1) + i * step).toISOString(),
  avg_price: price(i),
}));

describe('indexAt', () => {
  // 962 wide: the plot runs from x=46 to x=946 (900 units).
  test('maps the plot edges and middle to points', () => {
    expect(ChartZoom.indexAt(46, 962, 91, 91)).toBe(0);
    expect(ChartZoom.indexAt(496, 962, 91, 91)).toBe(45);
    expect(ChartZoom.indexAt(946, 962, 91, 91)).toBe(90);
  });

  test('clamps drags that leave the plot', () => {
    expect(ChartZoom.indexAt(-100, 962, 91, 91)).toBe(0);
    expect(ChartZoom.indexAt(5000, 962, 91, 91)).toBe(90);
  });

  test('clamps the forecast slots to the last data point', () => {
    expect(ChartZoom.indexAt(946, 962, 97, 90)).toBe(89);
  });
});

describe('rangeBetween and pointsIn', () => {
  const points = series(10);

  test('selects the same inclusive range in either drag direction', () => {
    const range = ChartZoom.rangeBetween(points, 6, 2);
    expect(range).toEqual(ChartZoom.rangeBetween(points, 2, 6));
    expect(ChartZoom.pointsIn(points, range)).toEqual(points.slice(2, 7));
  });

  test('rejects a selection of a single point', () => {
    expect(ChartZoom.rangeBetween(points, 3, 3)).toBeNull();
  });
});

// Minimal DOM: just what ChartZoom touches. The SVG is 962px wide at x=0.
function fakeChart() {
  const emitter = () => {
    const listeners = {};
    return {
      addEventListener: (type, fn) => { (listeners[type] ??= new Set()).add(fn); },
      removeEventListener: (type, fn) => { listeners[type]?.delete(fn); },
      emit: (type, e = {}) => [...(listeners[type] ?? [])].forEach(fn => fn(e)),
    };
  };
  const win = emitter();
  const children = [];
  const element = () => {
    const el = { ...emitter(), style: {}, remove: () => children.splice(children.indexOf(el), 1) };
    return el;
  };
  const rect = { left: 0, right: 962, top: 0, height: 200 };
  const svg = { contains: () => true, getBoundingClientRect: () => ({ ...rect, width: 962 }), getAttribute: () => '0 0 962 200' };
  const area = {
    ...emitter(),
    ownerDocument: { defaultView: win, createElement: element },
    querySelector: () => svg,
    getBoundingClientRect: () => rect,
    appendChild: el => children.push(el),
  };
  const draws = [];
  const render = (key, points, forecast = null) => ChartZoom.render(area, key, points, forecast, (pts, fd, timeAxis) => {
    children.length = 0;            // drawing replaces the area's content
    draws.push({ pts, fd, timeAxis });
  });
  const down = x => area.emit('pointerdown', { button: 0, clientX: x, target: { closest: () => null }, preventDefault() {} });
  const drag = (from, to) => {
    down(from);
    win.emit('pointermove', { clientX: to });
    win.emit('pointerup', { clientX: to });
  };
  const resetButton = () => children.find(c => c.className === 'wfm-ph-zoom-reset');
  return { area, win, children, draws, render, down, drag, resetButton, last: () => draws.at(-1) };
}

describe('drag to zoom', () => {
  const points = series(91);

  test('redraws with only the selected dates and offers a reset', () => {
    const c = fakeChart();
    c.render('90days', points);
    expect(c.resetButton()).toBeUndefined();
    c.drag(246, 446);
    expect(c.last().pts).toEqual(points.slice(20, 41));
    expect(c.resetButton().textContent).toBe('Reset zoom');
  });

  test('can zoom again inside a zoomed range', () => {
    const c = fakeChart();
    c.render('90days', points);
    c.drag(246, 446);
    c.drag(46, 496);
    expect(c.last().pts).toEqual(points.slice(20, 31));
  });

  test.each([
    ['the reset button', c => c.resetButton().emit('click')],
    ['a double click', c => c.area.emit('dblclick')],
  ])('%s restores the full range and forecast', (_, reset) => {
    const forecast = { forecast: Array(7).fill({ avg: 1, upper: 2, lower: 1 }) };
    const c = fakeChart();
    c.render('90days', points, forecast);
    c.drag(246, 446);
    expect(c.last().fd).toBeNull();
    reset(c);
    expect(c.last().pts).toEqual(points);
    expect(c.last().fd).toBe(forecast);
    expect(c.resetButton()).toBeUndefined();
  });

  test('a click or a tiny drag does not zoom', () => {
    const c = fakeChart();
    c.render('90days', points);
    c.drag(300, 303);
    expect(c.draws).toHaveLength(1);
    expect(c.children).toHaveLength(0);
  });

  test('shows the selection box only while dragging', () => {
    const c = fakeChart();
    c.render('90days', points);
    c.down(200);
    c.win.emit('pointermove', { clientX: 300 });
    expect(c.children[0].style).toMatchObject({ left: '200px', width: '100px' });
    c.win.emit('pointercancel');
    expect(c.children).toHaveLength(0);
    c.win.emit('pointerup', { clientX: 300 });
    expect(c.draws).toHaveLength(1);
  });

  test('keeps the zoom on redraw and drops it for another range or rank', () => {
    const c = fakeChart();
    c.render('90days|0', points);
    c.drag(246, 446);
    c.render('90days|0', [...points]);
    expect(c.last().pts).toHaveLength(21);
    c.render('90days|5', points);
    expect(c.last().pts).toHaveLength(91);
  });

  test('does nothing while the area shows another chart, and starts unzoomed afterwards', () => {
    const c = fakeChart();
    c.render('90days', points);
    c.drag(246, 446);
    ChartZoom.disable(c.area);
    c.drag(46, 496);
    c.area.emit('dblclick');
    expect(c.draws).toHaveLength(2);
    c.render('90days', points);
    expect(c.last().pts).toHaveLength(91);
    c.drag(246, 446);
    expect(c.last().pts).toHaveLength(21);
  });

  test.each([[2, 255], [3, 265]])('keeps dates when zoomed into %i days of daily data', (count, to) => {
    const c = fakeChart();
    c.render('90days', points);
    c.drag(246, to);
    expect(c.last().pts).toHaveLength(count);
    expect(c.last().timeAxis).toBe(false);
  });

  test('labels times when zoomed into 48 hours or less of hourly data, dates otherwise', () => {
    const c = fakeChart();
    c.render('48hours', series(48, HOUR));
    expect(c.last().timeAxis).toBe(false);
    c.drag(246, 446);
    expect(c.last().timeAxis).toBe(true);
    c.render('90days', points);
    c.drag(246, 446);
    expect(c.last().timeAxis).toBe(false);
  });
});

describe('zoomed chart', () => {
  const context = vm.createContext({ VaultUtils: {}, MarketAPI: {}, browser: {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'shared.js'), 'utf8') + ';globalThis.build = buildChart;', context);
  const yLabels = svg => [...svg.matchAll(/text-anchor="end">(\d+)</g)].map(m => +m[1]);

  test('rescales the y-axis to the zoomed points', () => {
    const points = series(30, DAY, i => (i < 10 ? 500 : 20));
    expect(Math.max(...yLabels(context.build(points, 900, 200)))).toBeGreaterThan(500);
    expect(Math.max(...yLabels(context.build(points.slice(10), 900, 200)))).toBeLessThan(30);
  });

  test('puts times on the x-axis when asked', () => {
    expect(context.build(series(6, HOUR), 900, 200, null, true)).toMatch(/text-anchor="middle">\d{1,2}:00</);
  });
});
