/* Listening: a hand-written FFT and everything the visuals need to know about the
   sound right now. Pure maths, no browser APIs, so it can be tested in Node. */
(App => {
  'use strict';
  const { clamp, approach } = App;

  const SIZE = 4096;                       // samples per analysis window (about 85 ms at 48 kHz)
  const BANDS = 512;                       // log-spaced bands handed to the visuals
  const LOW_HZ = 30, HIGH_HZ = 16000;
  const RANGE_DB = 44;                     // quietest-to-loudest span that is drawn
  const TILT_DB = 3.6;                     // per octave: music falls off towards the treble, eyes expect it level
  const RATE = 80;                         // at most this many analyses a second

  /** In-place radix-2 complex FFT. */
  class FFT {
    constructor(n) {
      this.n = n;
      this.cos = new Float64Array(n / 2);
      this.sin = new Float64Array(n / 2);
      for (let i = 0; i < n / 2; i++) {
        this.cos[i] = Math.cos((-2 * Math.PI * i) / n);
        this.sin[i] = Math.sin((-2 * Math.PI * i) / n);
      }
      const bits = Math.log2(n);
      this.reversed = new Uint32Array(n);
      for (let i = 1; i < n; i++) this.reversed[i] = (this.reversed[i >> 1] >> 1) | ((i & 1) << (bits - 1));
    }

    forward(re, im) {
      const { n, cos, sin, reversed } = this;
      for (let i = 0; i < n; i++) {
        const j = reversed[i];
        if (j > i) {
          const r = re[i], m = im[i];
          re[i] = re[j]; im[i] = im[j];
          re[j] = r; im[j] = m;
        }
      }
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, stride = n / size;
        for (let start = 0; start < n; start += size) {
          for (let k = 0, t = 0; k < half; k++, t += stride) {
            const a = start + k, b = a + half;
            const r = re[b] * cos[t] - im[b] * sin[t];
            const m = re[b] * sin[t] + im[b] * cos[t];
            re[b] = re[a] - r; im[b] = im[a] - m;
            re[a] += r; im[a] += m;
          }
        }
      }
    }
  }

  const bandHz = x => LOW_HZ * (HIGH_HZ / LOW_HZ) ** x;                    // 0..1 along the axis -> Hz
  const hzBand = hz => Math.log(hz / LOW_HZ) / Math.log(HIGH_HZ / LOW_HZ); // and back

  class Listener {
    constructor(sampleRate) {
      this.sampleRate = sampleRate;
      this.fft = new FFT(SIZE);
      this.re = new Float64Array(SIZE);
      this.im = new Float64Array(SIZE);
      this.window = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (SIZE - 1)));

      const bins = SIZE / 2, hz = sampleRate / SIZE;
      this.hzPerBin = hz;
      this.power = new Float64Array(bins);
      this.db = [0, 1, 2].map(() => new Float64Array(bins).fill(-120));   // both channels, left, right
      this.loud = new Float64Array(bins);        // log-compressed level, used to spot onsets
      this.tilt = Float64Array.from({ length: bins }, (_, k) => TILT_DB * Math.log2(Math.max(k * hz, 70) / 1000));
      this.edges = Float64Array.from({ length: BANDS + 1 }, (_, b) => bandHz(b / BANDS) / hz);

      const bands = () => new Float32Array(BANDS);
      this.targets = [bands(), bands(), bands()];
      this.levels = [bands(), bands(), bands()]; // smoothed 0..1 height of every band: both, left, right
      this.level = this.levels[0];
      this.peak = bands();                       // slowly falling markers
      this.hold = bands();
      this.fall = bands();
      this.packed = new Float32Array(BANDS * 4); // level, peak, left, right for each band, ready to upload

      this.sensitivity = 0;                      // dB, from the settings slider
      this.reset();
    }

    reset() {
      this.reference = -40;                      // loudest band lately, dB
      this.loudness = -30;                       // overall loudness lately, dB
      this.clock = 0;
      this.sinceAnalysis = 1;
      this.parts = ['low', 'mid', 'high'].map((name, i) => ({
        name, average: 0, raw: 0,
        from: Math.max(1, Math.round([30, 250, 3500][i] / this.hzPerBin)),
        to: Math.min(SIZE / 2, Math.round([150, 2500, 12000][i] / this.hzPerBin)),       // headsets in a call run at 8 or 16 kHz
      }));
      this.low = this.mid = this.high = this.volume = 0;
      this.volumeRaw = 0;
      this.punch = 0; this.slowLow = 0;
      this.beat = 0; this.beats = 0; this.lastBeat = -1; this.lastHit = 0;
      this.flow = 0;
      this.novelty = [];
      for (const a of [...this.targets, ...this.levels, this.peak, this.fall, this.hold, this.loud]) a.fill(0);
    }

    /**
     * Call once per drawn frame. `left` and `right` end at sample `end`; pass null when nothing is playing.
     * Returns true on the frame a beat lands.
     */
    update(dt, left, right, end) {
      this.clock += dt;
      this.sinceAnalysis += dt;
      let onset = false;
      if (!left) {
        for (const t of this.targets) t.fill(0);
        for (const p of this.parts) p.raw = 0;
        this.volumeRaw = 0;
      } else if (this.sinceAnalysis >= 1 / RATE) {
        onset = this.#analyse(left, right, end, Math.min(this.sinceAnalysis, 0.1));
        this.sinceAnalysis = 0;
      }
      this.#smooth(dt);
      return onset;
    }

    #analyse(left, right, end, dt) {
      const { re, im, window: w, power, db, tilt, targets, edges } = this;
      const from = end - SIZE;
      // Both channels go through one transform: left as the real part, right as the imaginary part.
      for (let i = 0; i < SIZE; i++) { re[i] = left[from + i] * w[i]; im[i] = right[from + i] * w[i]; }
      this.fft.forward(re, im);

      const scale = 1 / (2 * (SIZE / 4) ** 2);   // a full-scale sine in both channels reads 0 dB
      for (let k = 1; k < SIZE / 2; k++) {
        const j = SIZE - k;
        // ...and the symmetry of real signals pulls the two channels apart again.
        const l = ((re[k] + re[j]) ** 2 + (im[k] - im[j]) ** 2) * scale / 2;
        const r = ((im[k] + im[j]) ** 2 + (re[j] - re[k]) ** 2) * scale / 2;
        power[k] = (l + r) / 2;
        db[0][k] = 10 * Math.log10(power[k] + 1e-12) + tilt[k];
        db[1][k] = 10 * Math.log10(l + 1e-12) + tilt[k];
        db[2][k] = 10 * Math.log10(r + 1e-12) + tilt[k];
      }

      for (let b = 0; b < BANDS; b++) {
        const a = edges[b], z = edges[b + 1];
        if (z - a < 1) {                         // several bands share a bin down here: interpolate
          const x = (a + z) / 2, i = Math.max(1, Math.floor(x)), t = clamp(x - i), s = t * t * (3 - 2 * t);
          for (let c = 0; c < 3; c++) targets[c][b] = db[c][i] + (db[c][i + 1] - db[c][i]) * s;
        } else {                                 // several bins share a band up here: take the loudest
          const first = Math.floor(a), last = Math.min(SIZE / 2 - 1, Math.floor(z));
          for (let c = 0; c < 3; c++) {
            let v = -120;
            for (let i = first; i <= last; i++) if (db[c][i] > v) v = db[c][i];
            targets[c][b] = v;
          }
        }
      }
      let loudest = -120;
      for (const v of targets[0]) if (v > loudest) loudest = v;

      // Automatic gain: follow the loudest band quickly up and slowly down, so quiet songs still fill the screen.
      this.reference += (Math.max(loudest, -62) - this.reference) * approach(dt, loudest > this.reference ? 0.25 : 7);
      const floor = this.reference - RANGE_DB - this.sensitivity;
      for (const t of targets) for (let b = 0; b < BANDS; b++) t[b] = clamp((t[b] - floor) / RANGE_DB) ** 1.6;

      let total = 0;
      for (const part of this.parts) {
        let sum = 0;
        for (let k = part.from; k < part.to; k++) sum += power[k];
        total += sum;
        const amp = Math.sqrt(sum);
        // Compare each part with its own recent average, so a kick reads as a kick in any mix.
        part.average += (amp - part.average) * approach(dt, amp > part.average ? 1.5 : 5);
        part.raw = clamp((amp / (part.average + 0.0015) - 0.35) / 1.5);
      }
      const totalDb = Math.max(10 * Math.log10(total + 1e-12), -60);
      this.loudness += (totalDb - this.loudness) * approach(dt, totalDb > this.loudness ? 0.6 : 14);
      this.volumeRaw = totalDb <= -60 ? 0 : clamp(0.9 + (totalDb - this.loudness) / 22);

      return this.#detectBeat();
    }

    /** Spectral flux: how much louder things just became, weighted towards the drums' low end. */
    #detectBeat() {
      const { power, loud, hzPerBin } = this;
      const kickEnd = Math.round(170 / hzPerBin), snareEnd = Math.min(SIZE / 2, Math.round(5000 / hzPerBin));
      let kick = 0, rest = 0;
      for (let k = 2; k < snareEnd; k++) {
        const now = Math.log1p(300 * Math.sqrt(power[k])), rise = now - loud[k];
        loud[k] = now;
        if (rise > 0) { if (k < kickEnd) kick += rise; else rest += rise; }
      }
      const value = kick / (kickEnd - 2) + (0.8 * rest) / (snareEnd - kickEnd);

      const recent = this.novelty;
      const mean = recent.reduce((a, b) => a + b, 0) / (recent.length || 1);
      const spread = Math.sqrt(recent.reduce((a, b) => a + (b - mean) ** 2, 0) / (recent.length || 1));
      const threshold = Math.max(mean + 1.7 * spread + 0.03, 0.64 * Math.max(0, ...recent));
      recent.push(value);
      if (recent.length > RATE * 1.5) recent.shift();

      // One beat per 0.24 s, unless a clearly bigger hit follows: that was the real one.
      const gap = this.clock - this.lastBeat, isBeat = value > threshold && (gap > 0.24 || (gap > 0.1 && value > 1.4 * this.lastHit));
      if (recent.length > 12 && isBeat) {
        this.lastBeat = this.clock;
        this.lastHit = value;
        this.beats++;
        this.beat = Math.max(this.beat, clamp(0.55 + (value - threshold) / (4 * spread + 0.05)));
        return true;
      }
      return false;
    }

    #smooth(dt) {
      const { targets, levels, level, peak, hold, fall, packed } = this;
      const up = approach(dt, 0.018), down = approach(dt, 0.13);
      for (let c = 0; c < 3; c++) {
        const t = targets[c], l = levels[c];
        for (let b = 0; b < BANDS; b++) l[b] += (t[b] - l[b]) * (t[b] > l[b] ? up : down);
      }
      for (let b = 0; b < BANDS; b++) {
        if (level[b] >= peak[b]) { peak[b] = level[b]; hold[b] = 0.45; fall[b] = 0; }
        else if ((hold[b] -= dt) < 0) { fall[b] += 1.6 * dt; peak[b] = Math.max(level[b], peak[b] - fall[b] * dt); }
        packed[b * 4] = level[b];
        packed[b * 4 + 1] = peak[b];
        packed[b * 4 + 2] = levels[1][b];
        packed[b * 4 + 3] = levels[2][b];
      }
      for (const { name, raw } of this.parts) this[name] += (raw - this[name]) * approach(dt, raw > this[name] ? 0.025 : 0.16);
      this.volume += (this.volumeRaw - this.volume) * approach(dt, this.volumeRaw > this.volume ? 0.06 : 0.3);
      this.slowLow += (this.low - this.slowLow) * approach(dt, 0.35);
      this.punch += (clamp((this.low - this.slowLow) * 1.8) - this.punch) * approach(dt, 0.045);
      this.beat *= Math.exp(-dt / 0.24);
      this.flow += dt * (0.12 + 0.9 * this.volume + 0.8 * this.low);   // a clock that runs with the energy of the song
    }
  }

  /** Where to start drawing the oscilloscope so the trace holds still: the steepest upward zero crossing. */
  function trigger(left, right, from, span) {
    let smooth = 0, best = from, steepest = 0, previous = 0;
    for (let i = from - 64; i < from + span; i++) {
      smooth += (left[i] + right[i] - smooth) * 0.06;
      if (i >= from && previous <= 0 && smooth > 0 && smooth - previous > steepest) { steepest = smooth - previous; best = i; }
      previous = smooth;
    }
    return best;
  }

  App.dsp = { FFT, Listener, trigger, SIZE, BANDS, bandHz, hzBand };
})(window.App);
