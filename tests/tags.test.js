const test = require('node:test');
const assert = require('node:assert/strict');
const { tags: { readTags, fromName } } = require('./load.js')('core', 'tags');

/* ---------- Building tiny music files by hand ---------- */

const text = s => [...Buffer.from(s, 'utf8')];
const be32 = n => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const le32 = n => be32(n).reverse();
const safe32 = n => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
const utf16 = s => [0xff, 0xfe, ...Buffer.from(s, 'utf16le')];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(24).fill(7)];
const file = (...parts) => new Blob([Uint8Array.from(parts.flat())]);

const frame = (id, body, version = 3) => [...text(id), ...(version === 4 ? safe32(body.length) : be32(body.length)), 0, 0, ...body];
const id3 = (frames, version = 3, flags = 0) => [...text('ID3'), version, 0, flags, ...safe32(frames.length), ...frames];
/** Silent MPEG-1 Layer III frames: 128 kbit/s, 44.1 kHz, stereo, 417 bytes each. */
const mp3 = n => Array.from({ length: n }, () => [0xff, 0xfb, 0x90, 0x00, ...Array(413).fill(0)]).flat();

test('MP3 with ID3v2.3: UTF-16 names, track number, year and front cover', async () => {
  const back = frame('APIC', [0, ...text('image/png'), 0, 4, 0, ...PNG.map(b => b ^ 1)]), front = frame('APIC', [0, ...text('image/png'), 0, 3, ...text('front'), 0, ...PNG]);
  const song = file(id3([...frame('TIT2', [1, ...utf16('Tïtle 日本')]), ...frame('TPE1', [0, ...text('Someone')]), ...frame('TRCK', [0, ...text('7/12')]), ...frame('TYER', [0, ...text('1999')]), ...back, ...front]), mp3(100));
  const t = await readTags(song, 'x.mp3', { cover: true });
  assert.deepEqual([t.title, t.artist, t.track, t.year], ['Tïtle 日本', 'Someone', 7, 1999]);
  assert.deepEqual([...new Uint8Array(await t.cover.arrayBuffer())], PNG);
  assert.equal(t.cover.type, 'image/png');
  assert.ok(Math.abs(t.duration - (100 * 1152) / 44100) < 0.05, `duration ${t.duration}`);
});

test('MP3 with ID3v2.4: UTF-8, several artists, and sizes written the old iTunes way', async () => {
  const long = 'A'.repeat(200);
  const proper = await readTags(file(id3([...frame('TIT2', [3, ...text(long)], 4), ...frame('TPE1', [3, ...text('One\0Two')], 4)], 4), mp3(4)), 'x.mp3');
  assert.deepEqual([proper.title, proper.artist], [long, 'One, Two']);
  const itunes = await readTags(file(id3([...frame('TIT2', [3, ...text(long)], 3), ...frame('TPE1', [3, ...text('One')], 3)], 4), mp3(4)), 'x.mp3');
  assert.deepEqual([itunes.title, itunes.artist], [long, 'One']);
});

test('MP3 with only an old ID3v1 tag at the end', async () => {
  const pad = (s, n) => [...text(s), ...Array(n - s.length).fill(0)];
  const t = await readTags(file(mp3(10), text('TAG'), pad('Old title', 30), pad('Old artist', 30), pad('Old album', 30), pad('1987', 4), Array(28).fill(0), 0, 5, 12), 'x.mp3');
  assert.deepEqual([t.title, t.artist, t.album, t.track], ['Old title', 'Old artist', 'Old album', 5]);
});

test('variable bit rate MP3: the length comes from the Xing header', async () => {
  const first = mp3(1);
  first.splice(4 + 32, 12, ...text('Xing'), ...be32(1), ...be32(5000));
  const t = await readTags(file(first, mp3(20)), 'x.mp3');
  assert.ok(Math.abs(t.duration - (5000 * 1152) / 44100) < 0.01);
});

const comments = (...list) => [...le32(3), ...text('app'), ...le32(list.length), ...list.flatMap(c => [...le32(Buffer.byteLength(c)), ...text(c)])];

test('FLAC: comments, picture and exact length', async () => {
  const block = (type, body, last = false) => [type | (last ? 128 : 0), ...be32(body.length).slice(1), ...body];
  const samples = 44100 * 125, info = [...Array(10).fill(0), 0x0a, 0xc4, 0x42, 0xf0, ...be32(samples), ...Array(16).fill(0)];
  const picture = [...be32(3), ...be32(9), ...text('image/png'), ...be32(0), ...Array(16).fill(0), ...be32(PNG.length), ...PNG];
  const t = await readTags(file(text('fLaC'), block(0, info), block(4, comments('TITLE=Näme', 'artist=A', 'ARTIST=B', 'TRACKNUMBER=3', 'DATE=2001-02-03')), block(6, picture, true)), 'x.flac', { cover: true });
  assert.deepEqual([t.title, t.artist, t.track, t.year, t.duration], ['Näme', 'A, B', 3, 2001, 125]);
  assert.equal(t.cover.size, PNG.length);
});

test('Opus: comments that span several segments, and length less the pre-skip', async () => {
  const page = (granule, packets) => {
    const segments = packets.flatMap(p => [...Array(Math.floor(p.length / 255)).fill(255), p.length % 255]);
    return [...text('OggS'), 0, 0, ...le32(granule), ...le32(0), ...Array(12).fill(0), segments.length, ...segments, ...packets.flat()];
  };
  const head = [...text('OpusHead'), 1, 2, 312 & 255, 312 >> 8, ...Array(7).fill(0)];
  const t = await readTags(file(page(0, [head]), page(0, [[...text('OpusTags'), ...comments(`TITLE=${'long '.repeat(120)}end`, 'ARTIST=Someone')]]), page(48000 * 90 + 312, [Array(100).fill(1)])), 'x.opus');
  assert.ok(t.title.startsWith('long long') && t.title.endsWith('end'));
  assert.deepEqual([t.artist, t.duration], ['Someone', 90]);
});

test('M4A: iTunes atoms, track number and cover', async () => {
  const atom = (type, ...body) => { const b = body.flat(); return [...be32(b.length + 8), ...[...type].map(c => c.charCodeAt(0)), ...b]; };
  const value = (type, body, kind = 1) => atom(type, atom('data', be32(kind), be32(0), body));
  const list = atom('ilst', value('\xa9nam', text('Söng')), value('\xa9ART', text('Band')), value('trkn', [0, 0, 0, 9, 0, 12, 0, 0], 0), value('covr', PNG, 14));
  const moov = atom('moov', atom('mvhd', be32(0), be32(0), be32(0), be32(1000), be32(61500), Array(80).fill(0)), atom('udta', atom('meta', be32(0), atom('hdlr', Array(25).fill(0)), list)));
  const t = await readTags(file(atom('ftyp', text('M4A '), be32(0)), atom('mdat', Array(5000).fill(1)), moov), 'x.m4a', { cover: true });
  assert.deepEqual([t.title, t.artist, t.track, t.duration], ['Söng', 'Band', 9, 61.5]);
  assert.equal(t.cover.type, 'image/png');
});

test('WAV: length from the header, names from the INFO list', async () => {
  const chunk = (id, body) => [...text(id), ...le32(body.length), ...body, ...(body.length & 1 ? [0] : [])];
  const format = [1, 0, 2, 0, ...le32(8000), ...le32(32000), 4, 0, 16, 0];
  const t = await readTags(file(text('RIFF'), le32(0), text('WAVE'), chunk('fmt ', format), chunk('LIST', [...text('INFO'), ...chunk('INAM', text('Name')), ...chunk('IART', text('Who'))]), chunk('data', Array(64000).fill(0))), 'x.wav');
  assert.deepEqual([t.title, t.artist, t.duration], ['Name', 'Who', 2]);
});

test('file names stand in for missing tags', () => {
  const guess = name => { const { artist, title } = fromName(name); return [artist, title]; };
  assert.deepEqual(guess('01. Artist - Title.mp3'), ['Artist', 'Title']);
  assert.deepEqual(guess('Artist – Some_Title [dQw4w9WgXcQ].opus'), ['Artist', 'Some Title']);
  assert.deepEqual(guess('Just a name.wav'), ['', 'Just a name']);
  assert.deepEqual(guess('99 Red Balloons.mp3'), ['', '99 Red Balloons']);
});

test('damaged files never throw and never hang', async () => {
  let seed = 7;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822507) ^ (seed >>> 13)) >>> 0) / 2 ** 32;
  const good = [
    [id3([...frame('TIT2', [1, ...utf16('Name')]), ...frame('APIC', [0, ...text('image/png'), 0, 3, 0, ...PNG])]), mp3(3)],
    [text('fLaC'), [4, 0, 0, 60], comments('TITLE=x', 'ARTIST=y'), Array(60).fill(0)],
    [text('OggS'), Array(22).fill(0), [2, 19, 40], text('OpusHead'), Array(60).fill(1)],
    [be32(16), text('ftypM4A '), be32(0), be32(60), text('moov'), be32(40), text('udta'), Array(50).fill(0)],
    [text('RIFF'), le32(90), text('WAVE'), text('fmt '), le32(16), Array(16).fill(1), text('LIST'), le32(30), text('INFO'), Array(40).fill(1)],
  ].map(parts => parts.flat());
  const warn = console.warn;
  console.warn = () => {};
  for (let round = 0; round < 600; round++) {
    const bytes = [...good[round % good.length]];
    for (let n = 0; n < 6; n++) bytes[Math.floor(random() * bytes.length)] = random() < 0.4 ? 255 : Math.floor(random() * 256);
    bytes.length = Math.floor(bytes.length * (0.3 + 0.7 * random()));
    const t = await readTags(new Blob([Uint8Array.from(bytes)]), 'broken name.mp3', { cover: true });
    assert.equal(typeof t.title, 'string');
  }
  console.warn = warn;
});
