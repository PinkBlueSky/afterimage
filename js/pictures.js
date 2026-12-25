/* Everything about still images: decoding, thumbnails, colours, and the artwork that is
   drawn for songs that come without a cover. */
(App => {
  'use strict';
  const { color } = App;

  const FULL = 2560, SOFT = 48, THUMB = 240;

  const makeCanvas = (width, height = width) => Object.assign(document.createElement('canvas'), { width, height });

  /** Decodes any image the browser understands onto a canvas no larger than `limit` on its longest side. */
  async function decode(blob, limit) {
    let source, done = () => {};
    try {
      source = await createImageBitmap(blob);
      done = () => source.close();
    } catch {                                     // SVG, mostly: bitmaps can't be made from it directly
      const url = URL.createObjectURL(blob);
      source = new Image();
      source.src = url;
      done = () => URL.revokeObjectURL(url);
      try { await source.decode(); } catch (error) { done(); throw error; }
    }
    const width = source.naturalWidth || source.width || 1024, height = source.naturalHeight || source.height || 1024;
    const k = Math.min(1, limit / Math.max(width, height));
    const canvas = makeCanvas(Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k))), g = canvas.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(source, 0, 0, canvas.width, canvas.height);
    done();
    return { canvas, width, height };
  }

  /** A picture ready for the stage: full size, a small blurred copy, and the colours found in it. */
  function prepare(canvas, details) {
    const small = makeCanvas(SOFT), g = small.getContext('2d', { willReadFrequently: true });
    g.drawImage(canvas, 0, 0, SOFT, SOFT);
    const palette = color.paletteFromPixels(g.getImageData(0, 0, SOFT, SOFT).data);
    const soft = makeCanvas(SOFT), s = soft.getContext('2d');
    s.filter = 'blur(3px)';
    s.drawImage(small, -4, -4, SOFT + 8, SOFT + 8);
    return { sharp: canvas, soft, palette, width: canvas.width, height: canvas.height, ...details };
  }

  async function open(blob) {
    const { canvas, width, height } = await decode(blob, FULL);
    return prepare(canvas, { blob, width, height });
  }

  /* ---------- Artwork for songs without a cover ---------- */

  function seeded(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return () => {
      h = Math.imul(h ^ (h >>> 15), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      return ((h ^= h >>> 16) >>> 0) / 2 ** 32;
    };
  }

  /** Bold tiles of arcs and circles. The song's own name picks the colours and layout, so it always looks the same. */
  function artwork(name) {
    const random = seeded(name), pick = list => list[Math.floor(random() * list.length)];
    const hue = random() * 360, away = hue + pick([35, 150, 180, 205, 325]);
    const fill = (L, C, h) => color.css(L, color.fitChroma(L, C, (h + 360) % 360), (h + 360) % 360);
    const inks = [fill(0.27, 0.07, hue), fill(0.47, 0.14, hue), fill(0.68, 0.17, away), fill(0.82, 0.12, away + 18), fill(0.93, 0.04, hue + 40)];
    const canvas = makeCanvas(960), g = canvas.getContext('2d'), cells = pick([3, 4, 4]), size = 960 / cells;
    for (let row = 0; row < cells; row++) {
      for (let col = 0; col < cells; col++) {
        const back = pick(inks), front = pick(inks.filter(i => i !== back)), third = pick(inks.filter(i => i !== back && i !== front));
        g.save();
        g.translate((col + 0.5) * size, (row + 0.5) * size);
        g.rotate((Math.floor(random() * 4) * Math.PI) / 2);
        g.beginPath(); g.rect(-size / 2 - 0.5, -size / 2 - 0.5, size + 1, size + 1); g.clip();
        g.fillStyle = back; g.fillRect(-size, -size, size * 2, size * 2);
        g.fillStyle = front;
        const disc = (x, y, r, ink) => { g.fillStyle = ink; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
        const corner = -size / 2, shape = Math.floor(random() * 6);
        if (shape === 0) { disc(corner, corner, size, front); disc(corner, corner, size * 0.5, third); }
        else if (shape === 1) { for (let k = 4; k > 0; k--) disc(corner, corner, (size * k) / 4, k % 2 ? back : front); }
        else if (shape === 2) { disc(0, 0, size * 0.36, front); disc(0, 0, size * 0.14, third); }
        else if (shape === 3) { disc(corner, 0, size / 2, front); disc(-corner, 0, size / 2, third); }
        else if (shape === 4) { g.beginPath(); g.moveTo(corner, corner); g.lineTo(-corner, corner); g.lineTo(corner, -corner); g.fill(); }
        else { for (let k = 0; k < 3; k++) g.fillRect(corner + (k * size) / 3, corner, size / 6, size); }
        g.restore();
      }
    }
    return prepare(canvas);
  }

  /* ---------- Thumbnails ---------- */

  /** Makes thumbnails for whatever is on screen, newest request first, and keeps the last few hundred. */
  class Thumbnails {
    #ready = new Map(); #waiting = []; #busy = 0;

    constructor(openFile) { this.openFile = openFile; }

    /** `wanted` is asked again just before decoding, so tiles that scrolled past cost nothing. */
    request(item, wanted, show) {
      const url = this.#ready.get(item.id);
      if (url) { this.#ready.delete(item.id); this.#ready.set(item.id, url); return show(url); }
      this.#waiting.push({ item, wanted, show });
      this.#next();
    }

    async #next() {
      if (this.#busy >= 3 || !this.#waiting.length) return;
      const { item, wanted, show } = this.#waiting.pop();
      if (!wanted()) return this.#next();
      this.#busy++;
      try {
        const url = this.#ready.get(item.id) ?? (await this.#make(item));
        if (wanted()) show(url);
      } catch {
        if (wanted()) show(null);
      }
      this.#busy--;
      this.#next();
      this.#next();
    }

    async #make(item) {
      const { canvas } = await decode(await this.openFile(item), THUMB * 2), side = Math.min(canvas.width, canvas.height);
      const tile = new OffscreenCanvas(THUMB, THUMB), g = tile.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(canvas, (canvas.width - side) / 2, (canvas.height - side) / 2, side, side, 0, 0, THUMB, THUMB);
      const url = URL.createObjectURL(await tile.convertToBlob({ type: 'image/webp', quality: 0.82 }));
      this.#ready.set(item.id, url);
      if (this.#ready.size > 600) { const [oldest, old] = this.#ready.entries().next().value; this.#ready.delete(oldest); URL.revokeObjectURL(old); }
      return url;
    }
  }

  App.pictures = { open, prepare, artwork, makeCanvas, Thumbnails };
})(window.App);
