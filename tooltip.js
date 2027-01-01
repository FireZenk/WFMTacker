/* WFM Tracker — hints of the elements with data-tooltip (widget and panel).
   One floating box outside the widget, so no scrolling or clipping container cuts it. */
(function (root) {
  'use strict';

  const GAP    = 7; // between the element and its hint
  const MARGIN = 6; // to the edges of the window

  // Only our own elements: warframe.market may use data-tooltip too.
  const TARGETS = ['#wfm-ph-widget', '#wfm-ph-watchlist-panel', '#wfm-panel-root']
    .map(scope => `${scope} [data-tooltip]`).join(', ');

  // Above the element when it fits, else below; always inside the window.
  function place(target, tip, view) {
    const above = target.top - GAP - tip.height;
    const top   = above >= MARGIN ? above : target.bottom + GAP;
    const left  = target.left + target.width / 2 - tip.width / 2;
    const clamp = (value, max) => Math.max(MARGIN, Math.min(value, max - MARGIN));
    return { left: clamp(left, view.width - tip.width), top: clamp(top, view.height - tip.height) };
  }

  function setup(doc) {
    let tip = null;
    let current = null;

    function hide() {
      current = null;
      if (tip) tip.hidden = true;
    }

    function show(target) {
      current = target;
      if (!tip) {
        tip = doc.createElement('div');
        tip.id = 'wfm-tooltip';
        tip.setAttribute('role', 'tooltip');
      }
      if (!tip.isConnected) doc.body.appendChild(tip);
      tip.textContent = target.dataset.tooltip;
      tip.hidden = false;
      // Measured at the corner: near the right edge the box would be squeezed.
      tip.style.left = tip.style.top = '0px';
      const { left, top } = place(target.getBoundingClientRect(), tip.getBoundingClientRect(),
        { width: doc.documentElement.clientWidth, height: root.innerHeight });
      tip.style.left = `${left}px`;
      tip.style.top  = `${top}px`;
    }

    doc.addEventListener('mouseover', e => {
      const target = e.target.closest?.(TARGETS);
      if (!target?.dataset.tooltip) hide();
      else if (target !== current) show(target);
    });
    doc.addEventListener('mouseout', e => { if (!e.relatedTarget) hide(); }); // left the window
    // A click may redraw the element and a scroll moves it away from its hint.
    doc.addEventListener('click', hide, true);
    doc.addEventListener('scroll', hide, true);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { place };
  else setup(root.document);
})(typeof globalThis !== 'undefined' ? globalThis : this);
