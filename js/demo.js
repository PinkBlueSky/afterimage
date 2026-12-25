/* A track and three pictures made entirely in code, so the app has something to play before
   you add your own files. Nothing here is downloaded or sampled. */
(App => {
  'use strict';

  /**
   * A one-minute track, computed sample by sample: oscillators, filters, echo, reverb and all.
   * It runs inside a worker, so everything it uses is defined in here.
   */
  function compose() {
    const RATE = 44100, BEAT = 60 / 112, BAR = BEAT * 4, BARS = 28, LENGTH = Math.ceil((BARS * BAR + 3) * RATE);
    const CHORDS = [
      { root: 29, notes: [53, 57, 60, 64, 67] },   // F major 9
      { root: 31, notes: [55, 59, 62, 64, 69] },   // G 6/9
      { root: 33, notes: [57, 60, 64, 67, 71] },   // A minor 9
      { root: 28, notes: [52, 55, 59, 62, 67] },   // E minor 7
    ];
    // [beat, note, length in beats] over four bars
    const MELODY = [
      [0, 76, 1.5], [1.5, 79, 0.5], [2, 81, 2], [4, 79, 1.5], [5.5, 76, 0.5], [6, 74, 2],
      [8, 72, 1.5], [9.5, 76, 0.5], [10, 83, 1], [11, 81, 1], [12, 79, 2.5], [14.5, 76, 0.5], [15, 74, 1],
    ];
    const bus = () => [new Float32Array(LENGTH), new Float32Array(LENGTH)];
    const drums = bus(), music = bus(), echo = bus();
    let seed = 1;
    const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2 ** 31);

    /** Adds one note: some oscillators through a gliding low-pass filter and a fade-in, fade-out envelope. */
    function play({ at, length, note, waves, gain, attack = 0.004, hold = 0, open = 8000, close = open, glide = 0.1, resonance = 0.8, pan = 0, vibrato = 0, to = music, send = 0 }) {
      const from = Math.round(at * RATE), n = Math.min(Math.round(length * RATE), LENGTH - from);
      const hz = 440 * 2 ** ((note - 69) / 12), left = Math.cos((pan + 1) * Math.PI / 4) * gain, right = Math.sin((pan + 1) * Math.PI / 4) * gain;
      const osc = waves.map(([shape, cents = 0]) => ({ shape, step: (hz * 2 ** (cents / 1200)) / RATE, phase: Math.abs(noise()) }));
      const damping = 1 / resonance, rise = attack * RATE, fall = Math.exp(-6 / Math.max(1, n - rise - hold * RATE));
      let level = 1, low = 0, band = 0, g = 0, a1 = 0;
      for (let i = 0; i < n; i++) {
        if (i % 32 === 0) {
          g = Math.tan((Math.PI * Math.min(16000, close + (open - close) * Math.exp(-i / (glide * RATE)))) / RATE);
          a1 = 1 / (1 + g * (g + damping));
        }
        const bend = vibrato ? 1 + vibrato * Math.sin((i * 33) / RATE) * Math.min(1, i / 12000) : 1;
        let x = 0;
        for (const o of osc) {
          const step = o.step * bend;
          let p = (o.phase += step);
          if (p >= 1) p = o.phase = p - 1;
          if (o.shape === 'sine') x += Math.sin(p * 6.283185307);
          else if (o.shape === 'triangle') x += 1 - 4 * Math.abs(p - 0.5);
          else {                                    // saw, with its sharp edge rounded off to avoid harsh aliasing
            let v = 2 * p - 1;
            if (p < step) { const t = p / step; v -= t + t - t * t - 1; } else if (p > 1 - step) { const t = (p - 1) / step; v -= t * t + t + t + 1; }
            x += v;
          }
        }
        const v1 = a1 * (band + g * (x - low)), v2 = low + g * v1;
        band = 2 * v1 - band; low = 2 * v2 - low;
        if (i > rise + hold * RATE) level *= fall;
        const out = v2 * level * Math.min(1, i / rise), k = from + i;
        to[0][k] += out * left; to[1][k] += out * right;
        if (send) { echo[0][k] += out * left * send; echo[1][k] += out * right * send; }
      }
    }

    function kick(at) {
      const from = Math.round(at * RATE);
      for (let i = 0, phase = 0; i < RATE * 0.4 && from + i < LENGTH; i++) {
        phase += (46 + 125 * Math.exp(-i / 1300)) / RATE;
        const v = Math.sin(phase * 6.283185307) * Math.exp(-i / 5200) * Math.min(1, i / 40) * 0.95 + noise() * Math.exp(-i / 60) * 0.12;
        drums[0][from + i] += v; drums[1][from + i] += v;
      }
    }

    /** Filtered noise: hats (high-pass), claps and the rush before the last section (band-pass). */
    function hiss({ at, length, tone, pass, gain, damping = 0.9, shape = x => Math.exp(-6 * x) }) {
      const from = Math.round(at * RATE), n = Math.min(Math.round(length * RATE), LENGTH - from);
      for (let c = 0; c < 2; c++) {
        let low = 0, band = 0, g = 0, a1 = 0;
        for (let i = 0; i < n; i++) {
          if (i % 32 === 0) {
            g = Math.tan((Math.PI * (typeof tone === 'function' ? tone(i / n) : tone)) / RATE);
            a1 = 1 / (1 + g * (g + damping));
          }
          const x = noise(), v1 = a1 * (band + g * (x - low)), v2 = low + g * v1;
          band = 2 * v1 - band; low = 2 * v2 - low;
          drums[c][from + i] += (pass === 'high' ? x - damping * v1 - v2 : v1) * gain * shape(i / n) * Math.min(1, i / 30);
        }
      }
    }

    const kicks = [];
    for (let bar = 0; bar < BARS; bar++) {
      const at = bar * BAR, { root, notes } = CHORDS[bar % 4];
      const beating = (bar >= 4 && bar < 16) || bar >= 20, full = (bar >= 8 && bar < 16) || bar >= 20;
      const open = bar < 8 ? 500 + bar * 130 : bar >= 16 && bar < 20 ? 700 + (bar - 16) * 500 : 1500;

      notes.forEach((note, i) => {
        for (const side of [-1, 1]) play({ at, length: BAR + 0.5, note, waves: [['saw', side * 7]], gain: 0.042, attack: 0.25, hold: BAR - 0.6, open, pan: side * (0.2 + i * 0.16), to: music });
      });
      for (let s = 0; s < 16; s++) {                // sixteenth-note plucks climbing around the chord
        if (bar < 2 && s % 2) continue;
        const note = notes[[0, 2, 4, 1, 3, 2, 4, 3][(s + bar) % 8]] + (s % 8 > 4 ? 24 : 12);
        play({ at: at + (s * BEAT) / 4, length: 0.3, note, waves: [['triangle'], ['saw', 5]], gain: s % 4 ? 0.07 : 0.1, open: open * 3, close: 450, glide: 0.07, resonance: 2.5, pan: ((s % 4) - 1.5) * 0.3, send: 0.6 });
      }
      if (!beating) continue;
      for (let beat = 0; beat < 4; beat++) {
        const t = at + beat * BEAT;
        kick(t);
        kicks.push(t);
        for (const [off, up] of [[0.5, 0], [0.75, 12]]) {
          play({ at: t + off * BEAT, length: 0.27, note: root + 12 + up, waves: [['saw'], ['sine']], gain: 0.3, open: 950, close: 130, glide: 0.07, resonance: 2.5 });
        }
        if (!full) continue;
        for (let h = 0; h < 4; h++) hiss({ at: t + (h * BEAT) / 4, length: h === 2 ? 0.2 : 0.06, tone: 7500, pass: 'high', damping: 1.3, gain: h === 2 ? 0.17 : 0.1 });
        if (beat % 2) for (const d of [0, 0.012, 0.026]) hiss({ at: t + d, length: d ? 0.24 : 0.04, tone: 1700, pass: 'band', gain: 0.55 });
      }
    }
    for (const start of [8, 12, 20, 24]) {
      for (const [beat, note, length] of MELODY) {
        const at = start * BAR + beat * BEAT, d = length * BEAT;
        play({ at, length: d + 0.3, note, waves: [['triangle', -4], ['saw', 4], ['triangle', 3]], gain: 0.085, attack: 0.02, hold: d * 0.6, open: 2600, close: 1700, glide: 0.4, vibrato: 0.004, send: 0.7 });
        play({ at, length: d + 0.3, note: note - 12, waves: [['sine']], gain: 0.07, attack: 0.02, hold: d * 0.6 });
      }
    }
    hiss({ at: 18 * BAR, length: 2 * BAR, tone: x => 300 * 20 ** x, pass: 'band', damping: 0.7, gain: 0.28, shape: x => x * x * (1 - x ** 30) });

    // Echo that bounces between the speakers
    const gap = Math.round(BEAT * 0.75 * RATE);
    for (let i = gap; i < LENGTH; i++) {
      echo[0][i] += echo[1][i - gap] * 0.45;
      echo[1][i] += echo[0][i - gap] * 0.45;
    }
    // Everything but the drums ducks under each kick
    const duck = new Float32Array(LENGTH).fill(1);
    for (const t of kicks) for (let i = 0, from = Math.round(t * RATE), n = Math.round(BEAT * 0.62 * RATE); i < n; i++) duck[from + i] = 0.3 + (0.7 * i) / n;
    for (let c = 0; c < 2; c++) for (let i = 0; i < LENGTH; i++) music[c][i] = (music[c][i] + echo[c][i] * 0.55) * duck[i];

    // Reverb: parallel combs smeared by all-pass filters
    const room = music.map((dry, c) => {
      const wet = new Float32Array(LENGTH), spread = c * 23;
      for (const size of [1116, 1277, 1422, 1617, 1188, 1491]) {
        const line = new Float32Array(size + spread);
        for (let i = 0, k = 0, soft = 0; i < LENGTH; i++) {
          const out = line[k];
          soft = out * 0.72 + soft * 0.28;
          line[k] = dry[i] + soft * 0.86;
          wet[i] += out;
          if (++k === line.length) k = 0;
        }
      }
      for (const size of [556, 441, 341]) {
        const line = new Float32Array(size + spread);
        for (let i = 0, k = 0; i < LENGTH; i++) {
          const held = line[k], v = wet[i] + held * 0.5;
          wet[i] = held - v * 0.5;
          line[k] = v;
          if (++k === line.length) k = 0;
        }
      }
      return wet;
    });

    const pcm = new Int16Array(LENGTH * 2);
    for (let i = 0; i < LENGTH; i++) for (let c = 0; c < 2; c++) pcm[i * 2 + c] = Math.tanh((drums[c][i] + music[c][i] * 1.15 + room[c][i] * 0.045) * 1.15) * 31000;
    return { pcm, rate: RATE };
  }

  /** Runs `fn` on another thread so the page stays responsive, or right here if workers are unavailable. */
  function inWorker(fn) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(new Blob([`const out = (${fn})(); postMessage(out, [out.pcm.buffer]);`], { type: 'text/javascript' }));
      const worker = new Worker(url), finish = () => { worker.terminate(); URL.revokeObjectURL(url); };
      worker.onmessage = e => { finish(); resolve(e.data); };
      worker.onerror = e => { finish(); reject(new Error(e.message)); };
    });
  }

  function toWav({ pcm, rate }) {
    const head = new DataView(new ArrayBuffer(44));
    const text = (at, s) => [...s].forEach((ch, i) => head.setUint8(at + i, ch.charCodeAt(0)));
    text(0, 'RIFF'); head.setUint32(4, 36 + pcm.byteLength, true); text(8, 'WAVEfmt ');
    head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 2, true);
    head.setUint32(24, rate, true); head.setUint32(28, rate * 4, true);
    head.setUint16(32, 4, true); head.setUint16(34, 16, true); text(36, 'data'); head.setUint32(40, pcm.byteLength, true);
    return new Blob([head, pcm], { type: 'audio/wav' });
  }

  /* ---------- Pictures ---------- */

  function random(seed) {
    return () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0), ((seed ^ (seed >>> 13)) >>> 0) / 2 ** 32);
  }
  function canvas(width, height) {
    const c = document.createElement('canvas');
    c.width = width; c.height = height;
    return [c, c.getContext('2d')];
  }

  /** Dusk over seven mountain ridges, each one darker and closer than the last. */
  function dusk() {
    const [c, g] = canvas(1600, 1000), rnd = random(11);
    const sky = g.createLinearGradient(0, 0, 0, 760);
    [[0, '#1b1f4b'], [0.35, '#5a3f86'], [0.62, '#d8577a'], [0.82, '#ff9166'], [1, '#ffd9a0']].forEach(([t, v]) => sky.addColorStop(t, v));
    g.fillStyle = sky; g.fillRect(0, 0, 1600, 1000);
    for (let i = 0; i < 150; i++) { g.fillStyle = `rgb(255 244 224 / ${rnd() * 0.8})`; const s = rnd() * 2.2; g.fillRect(rnd() * 1600, rnd() ** 1.6 * 420, s, s); }
    const glow = g.createRadialGradient(1080, 560, 30, 1080, 560, 420);
    glow.addColorStop(0, 'rgb(255 240 200 / .95)'); glow.addColorStop(0.16, 'rgb(255 214 150 / .55)'); glow.addColorStop(1, 'rgb(255 160 110 / 0)');
    g.fillStyle = glow; g.fillRect(0, 0, 1600, 1000);
    g.fillStyle = '#fff3d2'; g.beginPath(); g.arc(1080, 560, 62, 0, 7); g.fill();
    const tones = ['#e88a86', '#c0688a', '#8c4d85', '#613b78', '#3e2c63', '#251f49', '#12122e'];
    tones.forEach((fill, layer) => {
      const base = 590 + layer * 58, height = 70 + layer * 16, waves = Array.from({ length: 6 }, (_, k) => [(k + 1) * (0.0016 + layer * 0.0004) * (0.8 + rnd() * 0.5), rnd() * 7, 1 / (k + 1)]);
      g.fillStyle = fill; g.beginPath(); g.moveTo(0, 1000);
      for (let x = 0; x <= 1600; x += 4) g.lineTo(x, base - height * waves.reduce((sum, [f, p, a]) => sum + a * Math.abs(Math.sin(x * f * 2 + p)), 0) * 0.55 + (rnd() - 0.5) * (2 + layer));
      g.lineTo(1600, 1000); g.fill();
    });
    return c;
  }

  /** Layered paper flowers. */
  function flowers() {
    const [c, g] = canvas(1600, 1000), rnd = random(5);
    g.fillStyle = '#0f3d3e'; g.fillRect(0, 0, 1600, 1000);
    for (let i = 0; i < 46; i++) {
      g.save(); g.translate(rnd() * 1600, rnd() * 1000); g.rotate(rnd() * 7);
      g.fillStyle = ['#1c5a50', '#2b7359', '#14494a'][i % 3];
      g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(70, -60, 190, 0); g.quadraticCurveTo(70, 60, 0, 0); g.fill(); g.restore();
    }
    const sets = [['#ff6f59', '#ff9a76', '#ffd0a8'], ['#f4a6c0', '#ffd3df', '#fff2ee'], ['#ffc145', '#ffdf85', '#fff3c9'], ['#c94277', '#ee7ba0', '#ffc4d3']];
    const spots = Array.from({ length: 19 }, (_, i) => [(i % 5) * 380 + (Math.floor(i / 5) % 2) * 190 - 20 + rnd() * 90, Math.floor(i / 5) * 300 + 40 + rnd() * 80, 90 + rnd() * 95]);
    for (const [x, y, size] of spots.sort((a, b) => a[2] - b[2])) {
      const shades = sets[Math.floor(rnd() * sets.length)], petals = 7 + Math.floor(rnd() * 5);
      shades.forEach((fill, ring) => {
        const r = size * (1 - ring * 0.29), turn = rnd() * 7;
        g.fillStyle = fill; g.shadowColor = 'rgb(4 20 24 / .45)'; g.shadowBlur = 16; g.shadowOffsetY = 6;
        for (let p = 0; p < petals; p++) {
          g.save(); g.translate(x, y); g.rotate(turn + (p * Math.PI * 2) / petals);
          g.beginPath(); g.ellipse(r * 0.6, 0, r * 0.52, r * 0.27, 0, 0, 7); g.fill(); g.restore();
        }
      });
      g.shadowBlur = 0; g.shadowOffsetY = 0;
      g.fillStyle = '#3a1d2b'; g.beginPath(); g.arc(x, y, size * 0.15, 0, 7); g.fill();
      g.fillStyle = '#ffd25e';
      for (let k = 0; k < 14; k++) { const a = k * 2.4, d = size * 0.032 * Math.sqrt(k); g.beginPath(); g.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, size * 0.018, 0, 7); g.fill(); }
    }
    return c;
  }

  /** A sea of overlapping arcs under a low moon. */
  function tide() {
    const [c, g] = canvas(1600, 1000);
    const sky = g.createLinearGradient(0, 0, 0, 520);
    sky.addColorStop(0, '#0b1d3a'); sky.addColorStop(1, '#3f7ea6');
    g.fillStyle = sky; g.fillRect(0, 0, 1600, 1000);
    g.fillStyle = '#ffe9b8'; g.beginPath(); g.arc(470, 300, 128, 0, 7); g.fill();
    g.fillStyle = '#f7c873'; g.beginPath(); g.arc(470, 300, 128, 0.35, 2.4); g.fill();
    for (let row = 0; row < 13; row++) {
      const y = 430 + row * 52, r = 104;
      for (let x = (row % 2) * r - r; x < 1600 + r; x += r * 2) {
        ['#f3f7ee', '#0e4c6e', '#7fc7c9', '#14618a', '#d9efe4', '#0a3a5c'].forEach((fill, i) => {
          g.fillStyle = fill; g.globalAlpha = 1;
          g.beginPath(); g.arc(x, y + r * 0.5, r * (1 - i * 0.165), Math.PI, 0); g.fill();
        });
      }
    }
    return c;
  }

  const toBlob = c => new Promise(done => c.toBlob(done, 'image/jpeg', 0.92));

  App.demo = {
    compose, toWav,
    async track() {
      const sound = await inWorker(compose).catch(compose);
      return new File([toWav(sound)], 'First light.wav', { type: 'audio/wav' });
    },
    async pictures() {
      const made = [['Dusk.jpg', dusk], ['Paper flowers.jpg', flowers], ['Tide.jpg', tide]];
      return Promise.all(made.map(async ([name, paint]) => new File([await toBlob(paint())], name, { type: 'image/jpeg' })));
    },
  };
})(window.App);
