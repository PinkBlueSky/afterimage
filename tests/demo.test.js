const test = require('node:test');
const assert = require('node:assert/strict');
const { demo } = require('./load.js')('core', 'demo');

test('the demo track is clean audio: no dropouts, no runaway filters, sensible level', () => {
  const { pcm, rate } = demo.compose(), frames = pcm.length / 2, seconds = frames / rate;
  assert.ok(seconds > 60 && seconds < 66, `${seconds} s long`);
  let quietRun = 0, longest = 0, pinned = 0, energy = 0;
  for (let i = 0; i < frames - rate * 3; i++) {
    const l = pcm[i * 2], r = pcm[i * 2 + 1];
    quietRun = l === 0 && r === 0 ? quietRun + 1 : 0;
    longest = Math.max(longest, quietRun);
    if (Math.abs(l) > 30600) pinned++;
    energy += l * l + r * r;
  }
  assert.ok(longest < 60, `${longest} silent samples in a row`);
  assert.ok(pinned / frames < 0.002, `${((100 * pinned) / frames).toFixed(2)}% of samples are clipped`);
  const rms = 20 * Math.log10(Math.sqrt(energy / pcm.length) / 32768);
  assert.ok(rms > -20 && rms < -9, `average level ${rms.toFixed(1)} dB`);
});

test('the WAV header describes the audio correctly', async () => {
  const wav = demo.toWav({ pcm: new Int16Array(2000), rate: 44100 }), v = new DataView(await wav.arrayBuffer());
  const text = (at, n) => String.fromCharCode(...new Uint8Array(v.buffer, at, n));
  assert.deepEqual([text(0, 4), text(8, 4), text(36, 4)], ['RIFF', 'WAVE', 'data']);
  assert.equal(v.getUint32(24, true), 44100);
  assert.equal(v.getUint32(40, true), 4000);
  assert.equal(wav.size, 4044);
});
