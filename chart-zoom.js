/* WFM Tracker — drag-to-zoom for the price chart (shared by content script and panel) */

const ChartZoom = (() => {
  // Horizontal padding of the plot inside the SVG; must match buildChart().
  const PAD_L = 46, PAD_R = 16;
  // Shorter drags are treated as clicks.
  const MIN_DRAG_PX = 6;
  // Zoomed ranges of hourly data up to this long label the x-axis with times.
  const TIME_AXIS_MS = 48 * 3600 * 1000;
  const DAY_MS = 24 * 3600 * 1000;

  const states = new WeakMap();

  // Nearest data point to the SVG x coordinate `x`. The axis has `slots`
  // positions (data + forecast); only the first `count` hold data.
  function indexAt(x, width, slots, count) {
    const i = Math.round(((x - PAD_L) / (width - PAD_L - PAD_R)) * (slots - 1));
    return Math.max(0, Math.min(count - 1, i));
  }

  // The date range between two point indexes, in either order. null when it
  // holds fewer than two points, which is too few to draw.
  function rangeBetween(points, a, b) {
    const from = Math.min(a, b), to = Math.max(a, b);
    if (to - from < 1) return null;
    return { from: Date.parse(points[from].datetime), to: Date.parse(points[to].datetime) };
  }

  function pointsIn(points, range) {
    return points.filter(p => {
      const t = Date.parse(p.datetime);
      return t >= range.from && t <= range.to;
    });
  }

  // Daily points are at least a day apart, hourly ones are not.
  function isHourly(points) {
    return points.some((p, i) => i > 0 && Date.parse(p.datetime) - Date.parse(points[i - 1].datetime) < DAY_MS);
  }

  // Pointer position in SVG units (the SVG may be scaled by CSS).
  function svgX(svg, clientX) {
    const rect  = svg.getBoundingClientRect();
    const width = +svg.getAttribute('viewBox').split(' ')[2];
    return { x: (clientX - rect.left) * (width / rect.width), width };
  }

  function paint(area, state) {
    state.cancelDrag?.();
    let shown = state.zoom ? pointsIn(state.points, state.zoom) : state.points;
    if (state.zoom && shown.length < 2) {
      state.zoom = null;
      shown = state.points;
    }
    state.shown = shown;
    state.shownForecast = state.zoom ? null : state.forecastData;
    const timeAxis = !!state.zoom && state.zoom.to - state.zoom.from <= TIME_AXIS_MS && isHourly(state.points);
    state.draw(shown, state.shownForecast, timeAxis);
    if (!state.zoom) return;
    const reset = area.ownerDocument.createElement('button');
    reset.type = 'button';
    reset.className = 'wfm-ph-zoom-reset';
    reset.textContent = 'Reset zoom';
    reset.addEventListener('click', () => resetZoom(area, state));
    area.appendChild(reset);
  }

  function resetZoom(area, state) {
    if (!state.zoom) return;
    state.zoom = null;
    paint(area, state);
  }

  function startDrag(area, state, down) {
    if (!state.draw || down.button !== 0 || down.target.closest('.wfm-ph-zoom-reset')) return;
    const svg = area.querySelector('svg.wfm-ph-svg');
    if (!svg || !svg.contains(down.target)) return;
    down.preventDefault();
    state.cancelDrag?.();

    const doc = area.ownerDocument;
    const win = doc.defaultView;
    let box = null;

    const move = e => {
      if (!box && Math.abs(e.clientX - down.clientX) < MIN_DRAG_PX) return;
      const s = svg.getBoundingClientRect();
      const a = area.getBoundingClientRect();
      const clamp = x => Math.max(s.left, Math.min(s.right, x));
      const x1 = clamp(down.clientX), x2 = clamp(e.clientX);
      if (!box) {
        box = doc.createElement('div');
        box.className = 'wfm-ph-zoom-box';
        area.appendChild(box);
      }
      box.style.left   = `${Math.min(x1, x2) - a.left}px`;
      box.style.width  = `${Math.abs(x2 - x1)}px`;
      box.style.top    = `${s.top - a.top}px`;
      box.style.height = `${s.height}px`;
    };

    const stop = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', up);
      win.removeEventListener('pointercancel', stop);
      box?.remove();
      state.cancelDrag = null;
    };

    const up = e => {
      stop();
      if (Math.abs(e.clientX - down.clientX) < MIN_DRAG_PX) return;
      const count = state.shown.length;
      const slots = count + (state.shownForecast?.forecast?.length ?? 0);
      const at = clientX => {
        const { x, width } = svgX(svg, clientX);
        return indexAt(x, width, slots, count);
      };
      const range = rangeBetween(state.shown, at(down.clientX), at(e.clientX));
      if (!range) return;
      state.zoom = range;
      paint(area, state);
    };

    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', up);
    win.addEventListener('pointercancel', stop);
    state.cancelDrag = stop;
  }

  // Draws `points` into `area` through `draw(points, forecast, timeAxis)` and
  // lets the user drag to zoom. The zoom survives redraws with the same `key`
  // (window resize) and is dropped when the key changes (other range or rank).
  function render(area, key, points, forecastData, draw) {
    let state = states.get(area);
    if (!state) {
      state = { zoom: null };
      states.set(area, state);
      area.addEventListener('pointerdown', e => startDrag(area, state, e));
      area.addEventListener('dblclick', () => resetZoom(area, state));
    }
    if (state.key !== key) state.zoom = null;
    Object.assign(state, { key, points, forecastData, draw });
    paint(area, state);
  }

  // For when something else is drawn into `area`: drags and double clicks do
  // nothing, and the zoom is dropped, until the next render().
  function disable(area) {
    const state = states.get(area);
    if (!state) return;
    state.cancelDrag?.();
    state.zoom = null;
    state.draw = null;
  }

  return { render, disable, indexAt, rangeBetween, pointsIn };
})();

if (typeof module !== 'undefined') {
  module.exports = ChartZoom;
}
