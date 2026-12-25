/* Shared helpers. Every script hangs its exports on window.App, so the app runs
   straight from index.html: no build step, no server, no libraries. */
window.App = {};

(App => {
  'use strict';

  const clamp = (x, lo = 0, hi = 1) => (x < lo ? lo : x > hi ? hi : x);
  const lerp = (a, b, t) => a + (b - a) * t;

  /** How far to move towards a target after `dt` seconds. Keeps motion identical at 60 and 240 fps. */
  const approach = (dt, tau) => 1 - Math.exp(-dt / tau);

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '-:--';
    const s = Math.floor(seconds), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  }

  const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

  class Emitter {
    #handlers = new Map();
    on(type, fn) {
      if (!this.#handlers.has(type)) this.#handlers.set(type, new Set());
      this.#handlers.get(type).add(fn);
      return () => this.#handlers.get(type).delete(fn);
    }
    emit(type, detail) {
      for (const fn of [...(this.#handlers.get(type) ?? [])]) fn(detail);
    }
  }

  /** Runs `job` over `items`, at most `limit` at a time. */
  async function pool(items, limit, job) {
    let next = 0;
    const worker = async () => { while (next < items.length) await job(items[next++]); };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  }

  /** Calls `fn` at most once every `ms`, and always once more after the last request. */
  function throttle(fn, ms) {
    let timer = 0, last = -Infinity;
    return () => {
      if (timer) return;
      timer = setTimeout(() => { timer = 0; last = performance.now(); fn(); }, Math.max(0, last + ms - performance.now()));
    };
  }

  const $ = (selector, root = document) => root.querySelector(selector);

  /** el('button', { class: 'x', onclick }, 'label', child). Strings become text nodes, never markup. */
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'class') node.className = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    node.append(...children.filter(c => c !== null && c !== undefined && c !== false));
    return node;
  }

  const SVG = 'http://www.w3.org/2000/svg';
  function icon(name) {
    const svg = document.createElementNS(SVG, 'svg'), use = document.createElementNS(SVG, 'use');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);
    return svg;
  }

  Object.assign(App, { clamp, lerp, approach, formatTime, count, Emitter, pool, throttle, $, el, icon });
})(window.App);
