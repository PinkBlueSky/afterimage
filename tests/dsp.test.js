const test = require('node:test');
const assert = require('node:assert/strict');
const { dsp } = require('./load.js')('core', 'dsp');

const RATE = 48000;

/** Plays a mono signal through the listener at a steady frame rate and reports when beats fired. */
function listen(signal, { fps = 60, listener = new dsp.Listener(RATE), each = () => {} } = {}) {
  const beats = [];
  for (let end = dsp.SIZE; end < signal.length; end += RATE / fps) {
    if (listener.update(1 / fps, signal, signal, Math.floor(end))) beats.push(end / RATE);
    each(listener, end / RATE);
  }
  return { listener, beats };
}

test('FFT matches the textbook DFT', () => {
  const n = 64, re = Float64Array.from({ length: n }, () => Math.random() - 0.5), im = Float64Array.from({ length: n }, () => Math.random() - 0.5);
  const slow = Array.from({ length: n }, (_, k) => {
    let r = 0, i = 0;
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n;
      r += re[t] * Math.cos(a) - im[t] * Math.sin(a);
      i += re[t] * Math.sin(a) + im[t] * Math.cos(a);
    }
    return [r, i];
  });
  new dsp.FFT(n).forward(re, im);
  slow.forEach(([r, i], k) => { assert.ok(Math.abs(re[k] - r) < 1e-9 && Math.abs(im[k] - i) < 1e-9, `bin ${k}`); });
});

test('a pure tone lights up the band at its own frequency', () => {
  for (const hz of [60, 440, 1000, 5000, 12000]) {
    const { listener } = listen(Float32Array.from({ length: RATE }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE)));
    const loudest = listener.level.indexOf(Math.max(...listener.level)), found = dsp.bandHz((loudest + 0.5) / dsp.BANDS);
    assert.ok(Math.abs(Math.log2(found / hz)) < 0.12, `${hz} Hz showed up at ${found.toFixed(0)} Hz`);
  }
});

test('sound that cancels out in mono is still seen', () => {
  const l = new dsp.Listener(RATE), left = Float32Array.from({ length: dsp.SIZE }, (_, i) => Math.sin(i / 10)), right = left.map(v => -v);
  for (let i = 0; i < 30; i++) l.update(1 / 60, left, right, dsp.SIZE);
  assert.ok(Math.max(...l.level) > 0.8);
});

test('left and right are told apart', () => {
  const l = new dsp.Listener(RATE), tone = hz => Float32Array.from({ length: dsp.SIZE }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE));
  const left = tone(300), right = tone(3000);
  for (let i = 0; i < 30; i++) l.update(1 / 60, left, right, dsp.SIZE);
  const at = (channel, hz) => l.levels[channel][Math.round(dsp.hzBand(hz) * dsp.BANDS)];
  assert.ok(at(1, 300) > 0.7 && at(1, 3000) < 0.05, `left: ${at(1, 300)} ${at(1, 3000)}`);
  assert.ok(at(2, 3000) > 0.7 && at(2, 300) < 0.05, `right: ${at(2, 3000)} ${at(2, 300)}`);
});

test('volume follows the song: quieter passages read lower', () => {
  const s = Float32Array.from({ length: RATE * 8 }, (_, i) => (i < RATE * 5 ? 0.5 : 0.09) * (Math.random() * 2 - 1));
  let loud = 0, soft = 0;
  listen(s, { each: (l, t) => { if (t > 3.5 && t < 5) loud = l.volume; if (t > 7) soft = l.volume; } });
  assert.ok(loud > 0.75 && soft > 0.1 && soft < loud - 0.25, `loud ${loud}, soft ${soft}`);
});

test('silence and near-silence stay dark, and nothing becomes NaN', () => {
  const quiet = listen(new Float32Array(RATE)).listener;
  assert.equal(Math.max(...quiet.level), 0);
  assert.equal(quiet.beats, 0);
  const hiss = listen(Float32Array.from({ length: RATE * 2 }, () => (Math.random() - 0.5) * 1e-4)).listener;
  assert.ok(Math.max(...hiss.level) < 0.35, `hiss reached ${Math.max(...hiss.level)}`);
  for (const v of [quiet.low, quiet.flow, hiss.volume, hiss.punch, ...hiss.packed]) assert.ok(Number.isFinite(v));
});

test('the low rates of a headset in a call are fine too', () => {
  for (const rate of [8000, 16000]) {
    const l = new dsp.Listener(rate), noise = Float32Array.from({ length: dsp.SIZE }, () => Math.random() - 0.5);
    for (let i = 0; i < 30; i++) l.update(1 / 60, noise, noise, dsp.SIZE);
    for (const v of [l.low, l.mid, l.high, l.volume, l.flow, l.beat, ...l.packed]) assert.ok(Number.isFinite(v), `${rate} Hz`);
    assert.ok(l.mid > 0 && l.volume > 0);
  }
});

function drums(bpm, seconds, { pad = 0.12 } = {}) {
  const out = new Float32Array(RATE * seconds), hits = [];
  for (let i = 0; i < out.length; i++) out[i] = pad * (Math.sin(i * 0.0288) + Math.sin(i * 0.0432) + 0.4 * (Math.random() - 0.5));
  for (let t = 0.5; t < seconds - 0.3; t += 60 / bpm) {
    hits.push(t);
    for (let i = 0, at = Math.floor(t * RATE), phase = 0; i < RATE * 0.25; i++) {
      phase += (2 * Math.PI * (45 + 110 * Math.exp(-i / 1400))) / RATE;
      out[at + i] += 0.75 * Math.exp(-i / 4200) * Math.sin(phase);
    }
  }
  return { out, hits };
}

test('beats land on the drum hits, at any frame rate', () => {
  for (const [bpm, fps] of [[90, 60], [128, 60], [128, 144], [174, 60], [120, 30]]) {
    const { out, hits } = drums(bpm, 14), { beats } = listen(out, { fps });
    const settled = hits.filter(t => t > 2), late = beats.filter(t => t > 1.9);
    const caught = settled.filter(t => late.some(b => b - t > -0.02 && b - t < 0.09)).length;
    const wrong = late.filter(b => !hits.some(t => b - t > -0.02 && b - t < 0.09)).length;
    assert.ok(caught / settled.length > 0.95, `${bpm} bpm at ${fps} fps: caught ${caught} of ${settled.length}`);
    assert.ok(wrong <= 1, `${bpm} bpm at ${fps} fps: ${wrong} false beats`);
  }
});

test('the picture moves the same way at 60 and 144 fps', () => {
  const { out } = drums(120, 6);
  const at = fps => { let sum = 0, n = 0; listen(out, { fps, each: (l, t) => { if (t > 2) { sum += l.low; n++; } } }); return sum / n; };
  assert.ok(Math.abs(at(60) - at(144)) < 0.06, `${at(60)} vs ${at(144)}`);
});

test('the oscilloscope trigger holds a tone still', () => {
  const s = Float32Array.from({ length: 8192 }, (_, i) => Math.sin((2 * Math.PI * 220 * i) / RATE)), period = RATE / 220;
  const offset = from => (dsp.trigger(s, s, from, 1024) % period) / period;
  const a = offset(1000), b = offset(1777), gap = Math.abs(a - b);
  assert.ok(Math.min(gap, 1 - gap) < 0.03);
});

test('beats follow the drums through a full mix, not the bass line', () => {
  const { demo } = require('./load.js')('demo'), { pcm, rate } = demo.compose(), BEAT = 60 / 112;
  const left = Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm[i * 2] / 32768), right = Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm[i * 2 + 1] / 32768);
  const listener = new dsp.Listener(rate), beats = [];
  for (let end = dsp.SIZE; end < left.length; end += rate / 60) if (listener.update(1 / 60, left, right, Math.floor(end))) beats.push(end / rate);
  for (const [from, to] of [[4, 8], [8, 16], [20, 28]]) {
    const hits = Array.from({ length: (to - from) * 4 }, (_, i) => (from * 4 + i) * BEAT), near = t => b => b - t > -0.03 && b - t < 0.1;
    const caught = hits.filter(t => beats.some(near(t))).length, extra = beats.filter(b => b > hits[0] - 0.02 && b < hits.at(-1) + 0.1 && !hits.some(t => near(t)(b))).length;
    assert.ok(caught / hits.length > 0.9, `bars ${from}-${to}: caught ${caught} of ${hits.length}`);
    assert.ok(extra / hits.length < 0.4, `bars ${from}-${to}: ${extra} extra beats for ${hits.length} hits`);
  }
});
