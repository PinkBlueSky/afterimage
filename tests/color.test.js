const test = require('node:test');
const assert = require('node:assert/strict');
const { color } = require('./load.js')('core', 'color');

const picture = (...colours) => Uint8ClampedArray.from(Array.from({ length: 48 * 48 }, (_, i) => [...colours[Math.floor((i * colours.length) / (48 * 48))], 255]).flat());
const lightness = (ramp, i) => color.linearToLab(...ramp.subarray(i * 4, i * 4 + 3))[0];

test('colours survive the trip to OKLab and back', () => {
  for (const rgb of [[0, 0, 0], [1, 1, 1], [0.2, 0.7, 0.1], [0.9, 0.05, 0.4]]) {
    color.labToLinear(...color.linearToLab(...rgb)).forEach((v, i) => assert.ok(Math.abs(v - rgb[i]) < 1e-4));
  }
});

test('every ramp runs evenly from dark to light, whatever the picture', () => {
  const pictures = { flowers: [[255, 90, 60], [20, 70, 60], [240, 160, 200]], neon: [[255, 0, 255], [0, 255, 0]], night: [[5, 5, 20]], snow: [[250, 250, 255]], red: [[200, 0, 0]] };
  const palettes = [...Object.values(color.PRESETS), ...Object.values(pictures).map(p => color.paletteFromPixels(picture(...p)))];
  for (const { name, ramp } of palettes) {
    let last = -1;
    for (let i = 0; i < 256; i += 5) { const L = lightness(ramp, i); assert.ok(L > last - 0.004, `${name} at ${i}`); last = L; }
    assert.ok(lightness(ramp, 0) < 0.15 && lightness(ramp, 255) > 0.9, name);
  }
});

test('the accent is always bright enough to read', () => {
  for (const p of [[[255, 0, 0]], [[0, 0, 90]], [[255, 255, 0]], [[128, 128, 128]]]) {
    const { accent } = color.paletteFromPixels(picture(...p));
    assert.equal(accent.L, 0.78);
    assert.ok(accent.C <= color.fitChroma(0.78, 0.165, accent.h) + 1e-6);
  }
});

test('a black-and-white picture stays monochrome, a red one stays red', () => {
  const grey = color.paletteFromPixels(picture([10, 10, 10], [120, 120, 120], [240, 240, 240])), red = color.paletteFromPixels(picture([190, 20, 20], [90, 10, 10]));
  assert.ok(grey.stops.every(([, C]) => C < 0.03));
  assert.ok(color.hueGap(red.accent.h, 27) < 15, `hue ${red.accent.h}`);
});

test('fully transparent pictures fall back to a preset', () => {
  assert.equal(color.paletteFromPixels(new Uint8ClampedArray(48 * 48 * 4)).name, 'Dusk');
});
