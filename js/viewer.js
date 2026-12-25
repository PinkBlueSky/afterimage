/* The picture viewer: fit, zoom towards the cursor, drag, rotate, and a crossfade between pictures. */
(App => {
  'use strict';
  const { clamp, el } = App;

  class Viewer {
    #host; #image = null; #picture = null; #scale = 1; #x = 0; #y = 0; #turn = 0; #fitted = true; #ticket = 0;

    constructor(host) {
      this.#host = host;
      new ResizeObserver(() => { if (this.#fitted) this.fit(); }).observe(host);

      host.addEventListener('wheel', e => { e.preventDefault(); this.zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0016)), e); }, { passive: false });
      host.addEventListener('dblclick', e => (this.#fitted ? this.actual(e) : this.fit()));
      let from = null;
      host.addEventListener('pointerdown', e => {
        if (e.button) return;
        from = { x: e.clientX - this.#x, y: e.clientY - this.#y };
        host.setPointerCapture(e.pointerId);
        host.classList.add('dragging');
      });
      host.addEventListener('pointermove', e => {
        if (!from) return;
        this.#x = e.clientX - from.x;
        this.#y = e.clientY - from.y;
        this.#place();
      });
      for (const type of ['pointerup', 'pointercancel']) host.addEventListener(type, () => { from = null; host.classList.remove('dragging'); });
    }

    /** Shows a prepared picture (see App.pictures.open). */
    async show(picture) {
      if (picture === this.#picture) return;
      this.#picture = picture;
      const ticket = ++this.#ticket;
      picture.blob ??= await new Promise(done => picture.sharp.toBlob(done));       // drawn artwork has no file of its own
      const url = URL.createObjectURL(picture.blob), next = el('img', { src: url, alt: picture.name ?? '', draggable: 'false' }), old = this.#image;
      await next.decode().catch(() => {});
      if (ticket !== this.#ticket) return URL.revokeObjectURL(url);
      this.#host.append(next);
      this.#host.style.backgroundImage = `linear-gradient(rgb(0 0 0 / .66), rgb(0 0 0 / .66)), url(${picture.soft.toDataURL()})`;
      this.#image = next;
      this.#turn = 0;
      this.fit();
      void next.offsetWidth;                          // start the fade from transparent
      next.classList.add('on');
      if (old) { old.classList.remove('on'); setTimeout(() => { old.remove(); URL.revokeObjectURL(old.src); }, 500); }
    }

    #room() {
      const sideways = this.#turn % 180 !== 0, { width, height } = this.#picture, { clientWidth, clientHeight } = this.#host;
      return { w: sideways ? height : width, h: sideways ? width : height, W: clientWidth, H: clientHeight };
    }

    get #fitScale() { const { w, h, W, H } = this.#room(); return Math.min(W / w, H / h, 3); }

    #place() {
      if (!this.#image) return;
      const { w, h, W, H } = this.#room(), s = this.#scale;
      // Keep the picture from being dragged out of sight.
      const limitX = Math.max(0, (w * s - W) / 2), limitY = Math.max(0, (h * s - H) / 2);
      this.#x = clamp(this.#x, -limitX, limitX);
      this.#y = clamp(this.#y, -limitY, limitY);
      const style = this.#image.style;
      style.width = `${this.#picture.width * s}px`;
      style.height = `${this.#picture.height * s}px`;
      style.transform = `translate(-50%, -50%) translate(${this.#x}px, ${this.#y}px) rotate(${this.#turn}deg)`;
    }

    fit() {
      if (!this.#picture || !this.#host.clientWidth) return;
      this.#fitted = true;
      this.#scale = this.#fitScale;
      this.#x = this.#y = 0;
      this.#place();
    }

    actual(point) { if (this.#picture) this.zoom(1 / window.devicePixelRatio / this.#scale, point); }

    zoom(by, point) {
      if (!this.#picture) return;
      const box = this.#host.getBoundingClientRect(), fit = this.#fitScale;
      const px = point ? point.clientX - box.left - box.width / 2 : 0, py = point ? point.clientY - box.top - box.height / 2 : 0;
      const to = clamp(this.#scale * by, Math.min(fit, 0.5), Math.max(12, fit)), k = to / this.#scale;
      this.#x = px - (px - this.#x) * k;
      this.#y = py - (py - this.#y) * k;
      this.#scale = to;
      this.#fitted = Math.abs(to / fit - 1) < 0.01;
      this.#place();
    }

    rotate() { this.#turn = (this.#turn + 90) % 360; if (this.#fitted) this.fit(); else this.#place(); }
  }

  App.Viewer = Viewer;
})(window.App);
