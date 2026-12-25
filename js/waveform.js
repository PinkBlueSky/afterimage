/* The song's shape along the bottom of the window. Height is loudness and colour is brightness of
   sound, so you can see the drop coming and click straight to it. */
(App => {
  'use strict';
  const { clamp, color, formatTime } = App;

  const COLUMNS = 1400, RATE = 11025, CHUNK_SECONDS = 75, LONGEST_WHOLE = 15 * 60, LARGEST_WHOLE = 400e6, LARGEST_UNKNOWN = 30e6;

  /**
   * Measures a song in three frequency ranges per column. MP3s are decoded a slice at a time, so even a
   * three-hour mix never needs more than a minute or so of raw audio in memory.
   */
  async function measure(file, track, onProgress, cancelled) {
    const sums = [0, 1, 2].map(() => new Float32Array(COLUMNS)), counts = new Float32Array(COLUMNS);
    const isMp3 = /\.mp3$/i.test(track.path) && track.start !== undefined && track.duration > 0;
    if (!isMp3 && (track.duration > LONGEST_WHOLE || file.size > (track.duration ? LARGEST_WHOLE : LARGEST_UNKNOWN))) return null;

    const decoder = new OfflineAudioContext(1, 1, RATE), whole = isMp3 ? null : await decoder.decodeAudioData(await file.arrayBuffer());
    const duration = whole?.duration ?? track.duration, lowPass = 1 - Math.exp((-2 * Math.PI * 180) / RATE), midPass = 1 - Math.exp((-2 * Math.PI * 1700) / RATE);
    track.duration ||= duration;                    // some recordings don't say how long they are
    let time = 0, a = 0, b = 0;
    const add = audio => {
      const channels = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, c) => audio.getChannelData(c)), scale = COLUMNS / (duration * RATE), from = time * RATE;
      for (let i = 0; i < audio.length; i++) {
        const x = channels.length === 2 ? (channels[0][i] + channels[1][i]) / 2 : channels[0][i], k = Math.min(COLUMNS - 1, Math.floor((from + i) * scale));
        a += (x - a) * lowPass;
        b += (x - b) * midPass;
        sums[0][k] += a * a;
        sums[1][k] += (b - a) * (b - a);
        sums[2][k] += (x - b) * (x - b);
        counts[k]++;
      }
      time += audio.duration;
    };

    if (whole) add(whole);
    else {
      const chunk = Math.max(2 ** 18, Math.ceil(((file.size - track.start) / duration) * CHUNK_SECONDS));
      for (let at = track.start; at < file.size && !cancelled(); at += chunk) {
        const bytes = await file.slice(at, at + chunk).arrayBuffer();
        const first = at === track.start ? 0 : Math.max(0, App.tags.findFrame(new Uint8Array(bytes, 0, Math.min(8192, bytes.byteLength))));
        try { add(await decoder.decodeAudioData(bytes.slice(first))); } catch { time += (bytes.byteLength / (file.size - track.start)) * duration; }   // damaged stretch: leave a gap
        if (!cancelled()) onProgress(shape(sums, counts));
      }
    }
    return cancelled() ? null : shape(sums, counts);
  }

  /** Turns raw sums into heights (0..1) and tones (0 = all bass, 1 = all treble). */
  function shape(sums, counts) {
    const height = new Float32Array(COLUMNS), tone = new Float32Array(COLUMNS);
    for (let i = 0; i < COLUMNS; i++) {
      if (!counts[i]) continue;
      const [low, mid, high] = sums.map(s => Math.sqrt(s[i] / counts[i])), presence = high * 3.2;     // treble is quieter but just as audible
      height[i] = Math.sqrt((sums[0][i] + sums[1][i] + sums[2][i]) / counts[i]);
      tone[i] = (mid * 0.5 + presence) / (low + mid + presence + 1e-6);
    }
    const loud = [...height].sort((x, y) => x - y)[Math.floor(COLUMNS * 0.985)] || 1;
    for (let i = 0; i < COLUMNS; i++) height[i] = clamp(height[i] / loud) ** 1.25;
    return { height, tone };
  }

  class Waveform {
    #canvas; #tip; #player; #data = null; #shown = new Float32Array(COLUMNS); #job = 0; #ramp = null;
    #bright = document.createElement('canvas'); #dim = document.createElement('canvas'); #dirty = true; #hover = null; #dragging = false; #settled = false; #last = '';

    constructor(canvas, tip, player) {
      this.#canvas = canvas;
      this.#tip = tip;
      this.#player = player;
      new ResizeObserver(() => { this.#dirty = true; }).observe(canvas);

      const at = e => clamp((e.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth);
      const show = x => {
        this.#hover = x;
        const usable = x !== null && player.duration > 0;
        tip.hidden = !usable;
        if (usable) {
          tip.textContent = formatTime(x * player.duration);
          tip.style.left = `${clamp(x * canvas.clientWidth, 26, canvas.clientWidth - 26)}px`;
        }
      };
      canvas.addEventListener('pointermove', e => { show(at(e)); if (this.#dragging) player.seek(at(e) * player.duration); });
      canvas.addEventListener('pointerleave', () => show(null));
      canvas.addEventListener('pointerdown', e => { if (e.button || !player.duration) return; canvas.setPointerCapture(e.pointerId); this.#dragging = true; player.seek(at(e) * player.duration); });
      for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => { this.#dragging = false; });
      canvas.addEventListener('keydown', e => {
        const step = { ArrowLeft: -5, ArrowRight: 5, PageDown: -30, PageUp: 30 }[e.key];
        if (step) player.seek(player.time + step);
        else if (e.key === 'Home') player.seek(0);
        else return;
        e.preventDefault();
        e.stopPropagation();
      });
    }

    set palette(palette) { this.#ramp = palette.ramp; this.#dirty = true; }

    clear() { this.#job++; this.#data = null; this.#settled = false; this.#dirty = true; }

    async load(file, track) {
      this.clear();
      const job = this.#job, update = data => { if (job === this.#job && data) { this.#data = data; this.#settled = false; } };
      try { update(await measure(file, track, update, () => job !== this.#job)); } catch (error) { console.warn('No waveform for this song', error); }
    }

    /** Called every frame: grows new parts into place and moves the playhead. */
    draw(dt) {
      const canvas = this.#canvas, ratio = window.devicePixelRatio, width = Math.round(canvas.clientWidth * ratio), height = Math.round(canvas.clientHeight * ratio);
      if (!width || !this.#ramp) return;
      if (!this.#settled) {
        const ease = App.approach(dt, 0.12);
        let moving = false;
        for (let i = 0; i < COLUMNS; i++) {
          const gap = (this.#data ? this.#data.height[i] : 0) - this.#shown[i];
          this.#shown[i] += gap * ease;
          if (Math.abs(gap) > 0.002) moving = true;
        }
        this.#settled = !moving;
        this.#dirty = true;
      }
      if (this.#dirty) this.#paint(width, height);

      const { time, duration } = this.#player, x = duration ? clamp(time / duration) * width : 0, hover = this.#hover === null || !duration ? -1 : Math.round(this.#hover * width);
      const state = `${Math.round(x * 2)} ${hover} ${width}`;
      if (!this.#dirty && state === this.#last) return;
      this.#last = state;
      this.#dirty = false;
      const g = canvas.getContext('2d');
      g.clearRect(0, 0, width, height);
      g.drawImage(this.#dim, 0, 0);
      if (x > 0) {
        g.drawImage(this.#bright, 0, 0, x, height, 0, 0, x, height);
        g.fillStyle = color.rampCss(this.#ramp, 1);
        g.fillRect(Math.round(x - ratio), 0, Math.max(1, Math.round(2 * ratio)), height);
      }
      if (hover >= 0) { g.fillStyle = 'rgb(255 255 255 / .55)'; g.fillRect(hover, 0, Math.max(1, Math.round(ratio)), height); }
    }

    #paint(width, height) {
      if (this.#canvas.width !== width || this.#canvas.height !== height) { this.#canvas.width = width; this.#canvas.height = height; }
      // Several columns can share a pixel in a narrow window. Averaging them keeps the outline clean.
      const tones = this.#data?.tone, span = COLUMNS / width;
      const sample = (values, x) => {
        if (!values) return 0;
        if (span <= 1) { const at = Math.min(COLUMNS - 1.001, x * span), i = Math.floor(at); return values[i] + (values[i + 1] - values[i]) * (at - i); }
        const from = Math.floor(x * span), to = Math.min(COLUMNS, Math.max(from + 1, Math.floor((x + 1) * span)));
        let sum = 0;
        for (let i = from; i < to; i++) sum += values[i];
        return sum / (to - from);
      };
      const inks = Array.from({ length: 24 }, (_, i) => color.rampCss(this.#ramp, 0.36 + (0.5 * i) / 23)), line = 2 * window.devicePixelRatio, room = height * 0.94 - line;
      for (const [layer, alpha] of [[this.#bright, 1], [this.#dim, 0.34]]) {
        layer.width = width; layer.height = height;
        const g = layer.getContext('2d');
        g.globalAlpha = alpha;
        for (let x = 0; x < width; x++) {
          const h = sample(this.#shown, x);
          g.fillStyle = inks[Math.round(clamp(sample(tones, x) * 1.5) * 23)];
          g.fillRect(x, height - line - h * room, 1, line + h * room);
        }
      }
    }
  }

  App.Waveform = Waveform;
})(window.App);
