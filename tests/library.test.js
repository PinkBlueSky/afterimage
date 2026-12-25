const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./load.js');

const App = load('core', 'store');
const saved = new Map();
App.db = { all: async () => [...saved.values()], put: async record => { saved.set(record.id, record); }, remove: async id => { saved.delete(id); } };
load('tags', 'library');
console.warn = () => {};

/* ---------- Pretend folders ---------- */

let edits = 0;
const song = (name, extra = '') => new File([`not music ${extra}`], name, { lastModified: 1000 + edits++ });

/** A folder handle over a plain object: { 'a.mp3': File, Sub: { ... } }. */
class Folder {
  kind = 'directory';
  static handles = new Map();
  static of(name, tree) { if (!Folder.handles.has(tree)) Folder.handles.set(tree, new Folder(name, tree)); return Folder.handles.get(tree); }
  constructor(name, tree) { this.name = name; this.tree = tree; this.permission = 'granted'; }
  async *entries() {
    if (this.broken) throw new Error('gone');
    for (const [name, value] of Object.entries(this.tree)) yield [name, value instanceof File ? { kind: 'file', name, getFile: async () => value } : Folder.of(name, value)];
  }
  async getDirectoryHandle(name) { return Folder.of(name, this.tree[name]); }
  async getFileHandle(name) { if (!this.tree[name]) throw new Error('no such file'); return { getFile: async () => this.tree[name] }; }
  async isSameEntry(other) { return other.tree === this.tree; }
  async resolve(other) {
    const find = (tree, path) => { if (tree === other.tree) return path; for (const [k, v] of Object.entries(tree)) if (!(v instanceof File)) { const hit = find(v, [...path, k]); if (hit) return hit; } return null; };
    return find(this.tree, []);
  }
  async queryPermission() { return this.permission; }
  async requestPermission() { return (this.permission = this.answer ?? 'granted'); }
}

const both = { music: true, pictures: true };
async function add(library, name, tree, want = both) {
  globalThis.showDirectoryPicker = async () => Folder.of(name, tree);
  const heard = [], stop = library.on('problem', m => heard.push(m));
  await library.pickFolder(want);
  await settled(library);
  stop();
  return heard;
}
const settled = async library => { for (let i = 0; i < 40; i++) await new Promise(setImmediate); while (library.scanning) await new Promise(setImmediate); };
const paths = library => library.tracks.map(t => t.path).sort();

/* ---------- Tests ---------- */

test('finds songs and pictures at any depth and leaves the rest alone', async () => {
  const library = new App.Library();
  await add(library, 'Stuff', { 'b.mp3': song('b.mp3'), '._b.mp3': song('._b.mp3'), 'notes.txt': song('notes.txt'), '.dots.mp3': song('.dots.mp3'), 'p.JPG': song('p.JPG'), '.hidden': { 'x.mp3': song('x.mp3') }, Deep: { Deeper: { 'c.FLAC': song('c.FLAC'), 'cover.png': song('cover.png') } } });
  assert.deepEqual(paths(library), ['.dots.mp3', 'Deep/Deeper/c.FLAC', 'b.mp3']);
  assert.deepEqual(library.pictures.map(p => p.path), ['Deep/Deeper/cover.png', 'p.JPG']);
  const c = library.tracks.find(t => t.path.endsWith('c.FLAC'));
  assert.equal((await library.inspect(c, await library.file(c))).name, 'cover.png');
});

test('the same folder, or one inside or around it, never lists a song twice', async () => {
  const library = new App.Library(), inner = { 'a.mp3': song('a.mp3') }, outer = { Inner: inner, 'b.mp3': song('b.mp3') };
  await add(library, 'Inner', inner);
  await add(library, 'Inner', inner);
  assert.equal(library.tracks.length, 1);
  await add(library, 'Outer', outer);
  assert.deepEqual(paths(library), ['Inner/a.mp3', 'b.mp3']);
  assert.equal(library.folders.length, 1);
  const heard = await add(library, 'Inner', inner);
  assert.match(heard[0], /already here as part of “Outer”/);
  assert.equal(library.tracks.length, 2);
});

test('a music folder can lend its pictures later', async () => {
  const library = new App.Library(), art = { 'x.png': song('x.png'), 'hidden track.mp3': song('hidden track.mp3') }, tree = { 'a.mp3': song('a.mp3'), Art: art };
  await add(library, 'Music', tree, { music: true, pictures: false });
  assert.deepEqual([library.tracks.length, library.pictures.length], [2, 0]);
  await add(library, 'Art', art, { music: false, pictures: true });
  assert.deepEqual([library.tracks.length, library.pictures.length, library.folders.length], [2, 1, 2]);
});

test('a folder with nothing in it is not added, and says so', async () => {
  const library = new App.Library(), heard = await add(library, 'Papers', { 'a.txt': song('a.txt') }, { music: true, pictures: false });
  assert.deepEqual([library.folders.length, heard.length], [0, 1]);
  assert.match(heard[0], /No songs found in “Papers”/);
});

test('a rescan notices new, deleted and edited files', async () => {
  const library = new App.Library(), tree = { 'a.mp3': song('a.mp3'), 'b.mp3': song('b.mp3') };
  await add(library, 'M', tree);
  const kept = library.tracks.find(t => t.path === 'a.mp3'), before = kept.modified;
  delete tree['b.mp3'];
  tree['c.mp3'] = song('c.mp3');
  tree['a.mp3'] = song('a.mp3', 'edited');
  await library.rescan(library.folders[0]);
  assert.deepEqual(paths(library), ['a.mp3', 'c.mp3']);
  assert.ok(library.tracks.includes(kept) && kept.modified > before);
});

test('a folder removed during its scan stays removed', async () => {
  const library = new App.Library(), tree = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`${i}.mp3`, song(`${i}.mp3`)]));
  globalThis.showDirectoryPicker = async () => Folder.of('Big', tree);
  let removed = null;
  library.on('progress', () => { if (library.scanning?.done >= 50 && !removed) library.remove((removed = library.folders[0])); });
  await library.pickFolder(both);
  await settled(library);
  assert.ok(removed);
  assert.deepEqual([library.tracks.length, saved.has(removed.id)], [0, false]);
});

test('songs can be used, and are remembered, while a slow disk is still being read', async () => {
  const library = new App.Library(), handle = Folder.of('Slow', { 'b.mp3': song('b.mp3'), 'a.mp3': song('a.mp3'), 'c.mp3': song('c.mp3') }), quick = handle.entries.bind(handle);
  let more;
  handle.entries = async function* () { for await (const entry of quick()) { yield entry; if (entry[0] === 'a.mp3') await new Promise(go => { more = go; }); } };
  globalThis.showDirectoryPicker = async () => handle;
  library.pickFolder(both);
  while (library.tracks.length < 2) await new Promise(setImmediate);
  const early = library.tracks.find(t => t.path === 'a.mp3');
  assert.equal((await library.file(early)).name, 'a.mp3');
  assert.ok([...saved.values()].some(record => record.name === 'Slow'), 'closing the app now would not lose the folder');
  more();
  await settled(library);
  assert.deepEqual(paths(library), ['a.mp3', 'b.mp3', 'c.mp3']);
  assert.ok(library.tracks.includes(early), 'and it is still the same song');
});

test('a folder that has gone away is reported, and scanning ends', async () => {
  const library = new App.Library(), tree = { 'a.mp3': song('a.mp3') }, heard = [];
  await add(library, 'Stick', tree);
  Folder.of('Stick', tree).broken = true;
  library.on('problem', m => heard.push(m));
  await library.rescan(library.folders[0]);
  assert.match(heard[0], /“Stick” could not be read/);
  assert.deepEqual([library.scanning, library.tracks.length], [null, 1]);
});

test('remembered folders come back locked, and open with one permission', async () => {
  saved.clear();
  const tree = { 'a.mp3': song('a.mp3') }, first = new App.Library();
  await add(first, 'Kept', tree);
  const handle = Folder.of('Kept', tree), second = new App.Library();
  handle.permission = 'prompt';
  await second.restore();
  assert.deepEqual([second.tracks.length, second.tracks[0].tagged, second.locked.length], [1, true, 1]);
  await assert.rejects(second.file(second.tracks[0], { ask: false }), App.Locked);
  handle.answer = 'denied';
  await assert.rejects(second.file(second.tracks[0]), App.Locked);
  handle.answer = 'granted'; handle.permission = 'prompt';
  assert.equal((await second.file(second.tracks[0])).name, 'a.mp3');
  assert.equal(second.locked.length, 0);
});

test('a remembered folder is checked for changes by itself only if that is quick', async () => {
  const listedAgain = async (name, took) => {
    const tree = { 'a.mp3': song('a.mp3') }, first = new App.Library(), handle = Folder.of(name, tree);
    await add(first, name, tree);
    const record = [...saved.values()].find(r => r.name === name), entries = handle.entries.bind(handle);
    assert.ok(record.took >= 0);
    let listed = 0;
    Object.assign(record, { took });
    Object.assign(record.tracks[0], { tagged: undefined, title: '?' });
    handle.entries = () => { listed++; return entries(); };
    const second = new App.Library();
    await second.restore();
    await new Promise(done => setTimeout(done, 2700));
    await settled(second);
    assert.equal(second.tracks.find(t => t.folder.name === name).tagged, true, 'song details that were still missing are read either way');
    return listed;
  };
  saved.clear();
  assert.equal(await listedAgain('Quick', 40), 1);
  saved.clear();
  assert.equal(await listedAgain('Slow one', 60000), 0);
});

test('a browser that takes its permission back is asked again', async () => {
  const library = new App.Library(), tree = { 'a.mp3': song('a.mp3') };
  await add(library, 'Music', tree);
  const handle = Folder.of('Music', tree), refuse = () => { throw new DOMException('no longer allowed', 'NotAllowedError'); };
  Object.assign(handle, { permission: 'prompt', getFileHandle: refuse, entries: refuse });
  await assert.rejects(library.file(library.tracks[0]), App.Locked);
  assert.equal(library.locked.length, 1);

  library.folders[0].state = 'ready';             // the same, noticed by a rescan
  library.rescan(library.folders[0]);
  await settled(library);
  assert.equal(library.locked.length, 1);

  delete handle.getFileHandle; delete handle.entries;
  assert.equal((await library.file(library.tracks[0])).name, 'a.mp3', 'one answer opens it again');
});

test('a stray cover image is not used for a whole collection', async () => {
  const cover = async count => {
    const library = new App.Library(), names = Array.from({ length: count }, (_, i) => `${i}.mp3`);
    await add(library, 'Music', Object.fromEntries([...names.map(n => [n, song(n)]), ['Folder.jpg', song('Folder.jpg')]]));
    return (await library.inspect(library.tracks[0], await library.file(library.tracks[0])))?.name;
  };
  assert.deepEqual([await cover(12), await cover(300)], ['Folder.jpg', undefined]);
});

test('loose files: dropping one again finds it, a namesake is a different song', async () => {
  const library = new App.Library(), a = song('a.mp3', 'one'), b = song('a.mp3', 'another');
  const first = library.addFiles([a], both), again = library.addFiles([a], both), other = library.addFiles([b], both);
  assert.deepEqual([first.fresh, again.fresh, other.fresh, library.tracks.length], [1, 0, 1, 2]);
  assert.equal(again.songs[0], first.songs[0]);
  assert.notEqual(other.songs[0].id, first.songs[0].id);
});

test('sorting: numbers in order, accents ignored, unknown artists last', async () => {
  const library = new App.Library();
  library.tracks = [['Track 10', 'Zed'], ['Track 2', 'Zed'], ['b', ''], ['Éa', 'älpha'], ['Eb', 'Alpha']].map(([title, artist], i) => ({ title, artist, album: '', path: `${i}`, modified: i }));
  assert.deepEqual(library.view('', 'artist').map(t => t.title), ['Éa', 'Eb', 'Track 2', 'Track 10', 'b']);
  assert.deepEqual(library.view('', 'title').map(t => t.title), ['b', 'Éa', 'Eb', 'Track 2', 'Track 10']);
  assert.deepEqual(library.view('', 'newest').map(t => t.modified), [4, 3, 2, 1, 0]);
});

test('search: any order, any field, accents optional', () => {
  const library = new App.Library();
  library.tracks = [{ title: 'Déjà Vu', artist: 'Beyoncé', album: 'B’Day', path: 'x/1.mp3' }, { title: 'Halo', artist: 'Beyoncé', album: 'Sasha', path: 'x/2.mp3' }];
  const find = q => library.view(q, 'title').map(t => t.title);
  assert.deepEqual(find('beyonce deja'), ['Déjà Vu']);
  assert.deepEqual(find('BEYONCÉ'), ['Déjà Vu', 'Halo']);
  assert.deepEqual(find('nothing'), []);
});
