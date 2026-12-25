/* A scrolling list or grid that only keeps the visible cells in the page, so fifteen thousand
   songs scroll as smoothly as fifteen. Works with mouse, keyboard and screen readers. */
(App => {
  'use strict';
  const { clamp, el } = App;

  class VirtualList {
    items = [];
    active = -1;
    #cells = new Map(); #spare = []; #columns = 1; #size = 0; #row = 0; #width = 0;

    /**
     * @param host      the scrolling element
     * @param options   { row: px } for a list, or { tile: px, gap, pad } for a grid of squares,
     *                  create() -> element, update(cell, item, index), activate(item, index), open(item, index),
     *                  follow: true to activate items as the arrow keys reach them
     */
    constructor(host, options) {
      this.host = host;
      this.options = { gap: 0, pad: 0, ...options };
      this.sizer = el('div', { role: 'presentation' });
      host.append(this.sizer);
      host.addEventListener('scroll', () => this.#render(), { passive: true });
      host.addEventListener('keydown', e => this.#key(e));
      const at = e => { const cell = e.target.closest('.cell'); return cell ? Number(cell.dataset.index) : -1; };
      host.addEventListener('click', e => { const i = at(e); if (i >= 0) { this.#activate(i); this.options.activate(this.items[i], i); } });
      host.addEventListener('dblclick', e => { const i = at(e); if (i >= 0) this.options.open?.(this.items[i], i); });
      new ResizeObserver(() => this.#measure()).observe(host);
      this.#measure();
    }

    #measure() {
      const { row, tile, gap, pad } = this.options, width = this.host.clientWidth;
      if (!width) return;
      if (tile) {
        this.#columns = Math.max(2, Math.round((width - pad * 2 + gap) / (tile + gap)));
        this.#size = (width - pad * 2 - gap * (this.#columns - 1)) / this.#columns;
        this.#row = this.#size + gap;
      } else this.#row = row;
      if (width !== this.#width) this.#recycle();
      this.#width = width;
      this.sizer.style.height = `${Math.ceil(this.items.length / this.#columns) * this.#row + pad * 2 - (this.items.length ? gap : 0)}px`;
      this.#render();
    }

    /** Replaces the items. Whatever was at the top of the view stays there, even if its position changed. */
    set(items) {
      const { host, items: old } = this, line = Math.floor(host.scrollTop / (this.#row || 1)), offset = host.scrollTop - line * this.#row;
      const anchor = host.scrollTop > 0 ? old[line * this.#columns] : undefined, active = old[this.active];
      this.items = items;
      this.#activate(active ? items.indexOf(active) : -1);
      this.#recycle(i => items[i] === old[i]);          // cells that still show the right item stay put, so nothing flickers
      this.#measure();
      const to = anchor ? items.indexOf(anchor) : -1;
      if (to >= 0) host.scrollTop = Math.floor(to / this.#columns) * this.#row + offset;
      this.#render();
      this.refresh();
    }

    /** Redraws the visible cells after something about their items changed. */
    refresh() {
      for (const [i, cell] of this.#cells) {
        cell.classList.toggle('active', i === this.active);
        cell.setAttribute('aria-setsize', this.items.length);
        this.options.update(cell, this.items[i], i);
      }
    }

    #recycle(keep = () => false) {
      for (const [i, cell] of this.#cells) {
        if (i < this.items.length && keep(i)) continue;
        cell.remove();
        this.#spare.push(cell);
        this.#cells.delete(i);
      }
    }

    #render() {
      if (!this.#row) return;
      const { host, items, options: { gap, pad, tile } } = this;
      const first = Math.max(0, Math.floor((host.scrollTop - pad) / this.#row) - 2) * this.#columns;
      const last = Math.min(items.length, (Math.ceil((host.scrollTop + host.clientHeight - pad) / this.#row) + 2) * this.#columns);
      this.#recycle(i => i >= first && i < last);
      for (let i = first; i < last; i++) {
        if (this.#cells.has(i)) continue;
        const cell = this.#spare.pop() ?? this.options.create();
        cell.classList.add('cell');
        cell.classList.toggle('active', i === this.active);
        cell.dataset.index = i;
        cell.id = `${host.id}-${i}`;
        cell.setAttribute('role', 'option');
        cell.setAttribute('aria-setsize', items.length);
        cell.setAttribute('aria-posinset', i + 1);
        const x = pad + (i % this.#columns) * (this.#size + gap), y = pad + Math.floor(i / this.#columns) * this.#row;
        cell.style.transform = `translate(${x}px, ${y}px)`;
        cell.style.height = `${this.#row - gap}px`;
        if (tile) cell.style.width = `${this.#size}px`;
        this.#cells.set(i, cell);
        host.append(cell);
        this.options.update(cell, items[i], i);
      }
    }

    #activate(i) {
      this.#cells.get(this.active)?.classList.remove('active');
      this.active = i;
      this.#cells.get(i)?.classList.add('active');
      if (i < 0) this.host.removeAttribute('aria-activedescendant');
      else this.host.setAttribute('aria-activedescendant', `${this.host.id}-${i}`);
    }

    /** Makes an item the one the arrow keys carry on from. */
    mark(item) {
      this.#activate(this.items.indexOf(item));
      this.refresh();
    }

    /** Scrolls an item into view: just enough, or to the middle. */
    reveal(i, middle = false) {
      if (i < 0) return;
      this.#measure();                            // the list may only just have been shown
      const top = Math.floor(i / this.#columns) * this.#row, { scrollTop, clientHeight } = this.host;
      if (middle) this.host.scrollTop = top - (clientHeight - this.#row) / 2;
      else if (top < scrollTop) this.host.scrollTop = top;
      else if (top + this.#row > scrollTop + clientHeight) this.host.scrollTop = top + this.#row + this.options.pad * 2 - clientHeight;
      this.#render();
    }

    #key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey || !this.items.length) return;
      const page = Math.max(1, Math.floor(this.host.clientHeight / this.#row) - 1) * this.#columns, end = this.items.length - 1, sideways = this.#columns > 1;
      const to = { ArrowDown: this.active + this.#columns, ArrowUp: this.active - this.#columns, PageDown: this.active + page, PageUp: this.active - page, Home: 0, End: end, ...(sideways && { ArrowRight: this.active + 1, ArrowLeft: this.active - 1 }) }[e.key];
      if (to !== undefined) {
        const i = this.active < 0 && e.key !== 'End' ? 0 : clamp(to, 0, end);
        this.reveal(i);
        this.#activate(i);
        if (this.options.follow) this.options.activate(this.items[i], i);
      } else if (e.key === 'Enter' && this.active >= 0) {
        const item = this.items[this.active];
        this.options.activate(item, this.active);
        this.options.open?.(item, this.active);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    }
  }

  App.VirtualList = VirtualList;
})(window.App);
