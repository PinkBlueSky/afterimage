const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./load.js');

/* ---------- A pretend <audio> element ---------- */

let audio;
globalThis.Audio = class extends EventTarget {
  paused = true; ended = false; currentTime = 0; duration = 100; played = [];
  constructor() { super(); audio = this; }
  set src(url) { this.url = url; this.paused = true; this.ended = false; this.currentTime = 0; }
  get src() { return this.url; }
  async play() { if (!this.paused) return; this.paused = this.ended = false; this.played.push(this.url); this.fire('play', this.url.includes('bad') ? 'error' : 'playing'); }
  pause() { if (this.paused) return; this.paused = true; this.fire('pause'); }
  finish() { this.currentTime = this.duration; this.ended = this.paused = true; this.fire('pause', 'ended'); }
  fire(...types) { for (const type of types) this.dispatchEvent(new Event(type)); }
};
const node = () => ({ connect: x => x, gain: { setTargetAtTime() {} }, getFloatTimeDomainData() {} });
globalThis.AudioContext = class { state = 'running'; sampleRate = 48000; currentTime = 0; createMediaElementSource = node; createChannelSplitter = node; createGain = node; };
globalThis.GainNode = globalThis.AnalyserNode = function () { return node(); };
URL.createObjectURL = file => file.name;
URL.revokeObjectURL = () => {};

const App = load('core', 'store', 'tags', 'library', 'player');
const folder = { state: 'ready' };
const list = (...names) => names.map(title => ({ title, folder }));
const library = { file: async t => { if (t.missing) throw new Error('missing'); if (t.folder.state === 'locked') throw new App.Locked('Music'); return { name: t.title }; } };
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };

async function start(songs, index = 0, settings = {}) {
  Object.assign(App.settings, { shuffle: false, repeat: 'off' }, settings);
  const player = new App.Player(library);
  player.states = [];
  player.on('state', () => player.states.push(player.playing));
  await player.playFrom(songs, index);
  await settle();
  return player;
}
const finish = async () => { audio.finish(); await settle(); };

/* ---------- Tests ---------- */

test('songs follow one another, then stop', async () => {
  const player = await start(list('a', 'b', 'c'), 1);
  await finish();
  assert.equal(player.current.title, 'c');
  assert.deepEqual(player.states, [true], 'no flicker between songs');
  await finish();
  assert.deepEqual([player.current.title, player.playing, player.time], ['c', false, 0]);
  await player.play();
  assert.equal(player.playing, true);
});

test('repeat all wraps round, repeat one stays put, next always moves on', async () => {
  const player = await start(list('a', 'b'), 1, { repeat: 'all' });
  await finish();
  assert.equal(player.current.title, 'a');
  App.settings.repeat = 'one';
  await finish();
  assert.deepEqual([player.current.title, player.playing, player.time], ['a', true, 0]);
  await player.next(); await settle();
  assert.equal(player.current.title, 'b');
});

test('previous restarts a song that has been running, otherwise goes back', async () => {
  const player = await start(list('a', 'b', 'c'), 2);
  audio.currentTime = 10;
  await player.previous();
  assert.deepEqual([player.current.title, player.time], ['c', 0]);
  await player.previous(); await settle();
  assert.equal(player.current.title, 'b');
});

test('shuffle plays everything once before anything twice', async () => {
  const names = Array.from({ length: 30 }, (_, i) => `s${i}`), player = await start(list(...names), 4, { shuffle: true, repeat: 'all' });
  const heard = [player.current.title];
  for (let i = 1; i < 30; i++) { await finish(); heard.push(player.current.title); }
  assert.equal(new Set(heard).size, 30);
  assert.notDeepEqual(heard, names);
  await finish();
  assert.notEqual(player.current.title, heard[29], 'the new round does not repeat the last song');
});

test('turning shuffle off carries on from the current song', async () => {
  const player = await start(list('a', 'b', 'c', 'd'), 1, { shuffle: true });
  player.setShuffle(false);
  await player.next(); await settle();
  assert.equal(player.current.title, 'c');
});

test('songs that cannot be played are skipped, but not for ever', async () => {
  const player = await start(list('bad 1', 'bad 2', 'fine')), heard = [];
  assert.deepEqual([player.current.title, player.playing], ['fine', true]);
  const hopeless = await start(list(...Array.from({ length: 50 }, (_, i) => `bad ${i}`)), 0, { repeat: 'all' });
  hopeless.on('problem', m => heard.push(m));
  await settle(); await settle();
  assert.equal(hopeless.playing, false);
  assert.ok(audio.played.length <= 5, `${audio.played.length} tries`);
});

test('a song that is missing silences the one before it', async () => {
  const player = await start(list('a'));
  await player.playFrom([{ title: 'gone', folder, missing: true }], 0); await settle();
  assert.deepEqual([player.playing, audio.paused], [false, true]);
});

test('a song that ends while the next one is being opened does not skip it', async () => {
  const songs = list('a', 'b', 'c'), player = await start(songs);
  player.next();
  audio.finish();                                 // before the file of "b" has arrived
  await settle();
  assert.deepEqual([player.current.title, player.playing], ['b', true]);
});

test('seeking works in recordings that do not say how long they are', async () => {
  const player = await start(list('a'));
  audio.duration = Infinity;
  audio.currentTime = 30;
  player.seek(player.time + 5);
  assert.equal(player.time, 35);
});

test('a missing file is skipped too', async () => {
  const songs = list('gone', 'here');
  songs[0].missing = true;
  assert.equal((await start(songs)).current.title, 'here');
});

test('a locked folder stops playback and explains why', async () => {
  const player = new App.Player(library), heard = [];
  player.on('problem', m => heard.push(m));
  await player.playFrom([{ title: 'a', folder: { state: 'locked' } }], 0); await settle();
  assert.equal(player.playing, false);
  assert.match(heard[0], /needs your permission/);
});

test('a cued song waits at its old position until play is pressed', async () => {
  const player = new App.Player(library), songs = list('a', 'b');
  player.cue(songs[1], songs, 42); await settle();
  assert.deepEqual([player.playing, player.time, player.current.title], [false, 42, 'b']);
  await player.play(); await settle();
  assert.deepEqual([player.playing, audio.currentTime], [true, 42]);
});

test('pause pressed while a song is still loading is respected', async () => {
  const player = new App.Player(library);
  player.playFrom(list('a'), 0);
  assert.equal(player.playing, true, 'the button reacts at once');
  player.pause();
  await settle();
  assert.deepEqual([player.playing, audio.paused], [false, true]);
});

test('dropped songs play at once, then the list goes on where it was', async () => {
  const player = await start(list('a', 'b', 'c'), 1);
  await player.playNow(list('x', 'y')); await settle();
  const heard = [player.current.title];
  for (let i = 0; i < 2; i++) { await finish(); heard.push(player.current.title); }
  assert.deepEqual(heard, ['x', 'y', 'c']);
  await player.previous(); await settle();
  assert.equal(player.current.title, 'y');
  player.setShuffle(true); player.setShuffle(false);
  await player.next(); await settle();
  assert.equal(player.current.title, 'c', 'their place in the list survives shuffling');

  const fresh = new App.Player(library);
  await fresh.playNow(list('x', 'y')); await settle();
  assert.deepEqual([fresh.current.title, fresh.playing], ['x', true], 'also with nothing in the queue');
});

test('removing a folder drops its songs from the queue but not the one that is on', async () => {
  const songs = list('a', 'b', 'c', 'd'), player = await start(songs, 1);
  player.prune(t => t.title === 'a' || t.title === 'd');
  assert.equal(player.current.title, 'b');
  await player.next(); await settle();
  assert.equal(player.current.title, 'd');
});

test('songs from a removed folder stay away after shuffling', async () => {
  const songs = list('a', 'b', 'c', 'd'), player = await start(songs, 1);
  player.prune(track => track !== songs[2] && track !== songs[3]);
  player.setShuffle(true); player.setShuffle(false);
  await player.next(); await settle();
  assert.equal(player.current.title, 'a', 'wraps round to what is left');
});

test('news from the library while a song is opening does not silence it', async () => {
  const player = new App.Player(library);
  player.playFrom(list('a'), 0);
  player.preload();                               // main.js calls this whenever the library changes
  await settle();
  assert.deepEqual([player.playing, audio.paused], [true, false]);
});
