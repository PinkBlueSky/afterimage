/* Reading song details straight out of the files: ID3 (MP3), Vorbis comments (FLAC, Ogg, Opus),
   iTunes atoms (M4A, MP4) and WAV. Only the few kilobytes that matter are read, so a folder of
   thousands of songs scans quickly. */
(App => {
  'use strict';

  const CHUNK = 32 * 1024;
  const latin1 = new TextDecoder('windows-1252'), utf8 = new TextDecoder('utf-8');
  const utf16le = new TextDecoder('utf-16le'), utf16be = new TextDecoder('utf-16be');

  const be32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const be24 = (b, i) => (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
  const be16 = (b, i) => (b[i] << 8) | b[i + 1];
  const le32 = (b, i) => ((b[i + 3] << 24) | (b[i + 2] << 16) | (b[i + 1] << 8) | b[i]) >>> 0;
  const le16 = (b, i) => (b[i + 1] << 8) | b[i];
  const syncsafe = (b, i) => ((b[i] & 127) << 21) | ((b[i + 1] & 127) << 14) | ((b[i + 2] & 127) << 7) | (b[i + 3] & 127);
  const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));

  /** Random access to a file, with a small cache so neighbouring reads cost nothing. */
  class Source {
    #chunks = [];
    constructor(blob) { this.blob = blob; this.size = blob.size; }

    async bytes(at, length) {
      const end = Math.min(this.size, at + length);
      if (end <= at || at < 0) return new Uint8Array(0);
      for (const c of this.#chunks) {
        if (at >= c.at && end <= c.at + c.data.length) return c.data.subarray(at - c.at, end - c.at);
      }
      const data = new Uint8Array(await this.blob.slice(at, Math.max(end, Math.min(this.size, at + CHUNK))).arrayBuffer());
      this.#chunks.unshift({ at, data });
      this.#chunks.length = Math.min(this.#chunks.length, 4);
      return data.subarray(0, end - at);
    }
  }

  const clean = s => s.replace(/\uFEFF/g, '').replace(/\0+$/, '').split('\0').map(t => t.trim()).filter(Boolean).join(', ');
  const number = s => { const n = parseInt(s, 10); return Number.isFinite(n) && n > 0 ? n : undefined; };

  /* ---------- ID3v2 and MP3 ---------- */

  function decodeText(b) {
    const body = b.subarray(1);
    if (b[0] === 0) return clean(latin1.decode(body));
    if (b[0] === 3) return clean(utf8.decode(body));
    if (b[0] === 2 || (body[0] === 0xfe && body[1] === 0xff)) return clean(utf16be.decode(body));
    return clean(utf16le.decode(body));
  }

  /** Undoes "unsynchronisation": a zero byte that some writers insert after every 0xFF. */
  function resync(b) {
    const out = new Uint8Array(b.length);
    let n = 0;
    for (let i = 0; i < b.length; i++) {
      out[n++] = b[i];
      if (b[i] === 0xff && b[i + 1] === 0) i++;
    }
    return out.subarray(0, n);
  }

  const ID3_FIELDS = {
    TIT2: 'title', TPE1: 'artist', TALB: 'album', TPE2: 'albumArtist', TRCK: 'track', TPOS: 'disc',
    TT2: 'title', TP1: 'artist', TAL: 'album', TP2: 'albumArtist', TRK: 'track', TPA: 'disc',
  };

  async function readId3(src, base, tags, wantCover) {
    const head = await src.bytes(base, 10);
    if (head.length < 10 || ascii(head, 0, 3) !== 'ID3') return base;
    const version = head[3], flags = head[5], size = syncsafe(head, 6);
    const after = base + 10 + size + (flags & 0x10 ? 10 : 0);
    if (version < 2 || version > 4) return after;

    let body = src, pos = base + 10, end = Math.min(src.size, base + 10 + size);
    if (flags & 0x80 && version < 4) {
      const raw = resync(await src.bytes(pos, size));
      body = new Source(new Blob([raw]));
      pos = 0; end = raw.length;
    }
    if (flags & 0x40 && version > 2) {
      const ext = await body.bytes(pos, 4);
      pos += version === 3 ? be32(ext, 0) + 4 : syncsafe(ext, 0);
    }

    const idLength = version === 2 ? 3 : 4, headLength = version === 2 ? 6 : 10;
    const validId = b => b.length < idLength || b[0] === 0 || /^[A-Z0-9 ]+$/.test(ascii(b, 0, idLength));
    let coverRank = -1;

    while (pos + headLength < end) {
      const f = await body.bytes(pos, headLength);
      if (f.length < headLength || f[0] === 0) break;
      const id = ascii(f, 0, idLength);
      if (!/^[A-Z0-9 ]+$/.test(id)) break;

      let length = version === 2 ? be24(f, 3) : version === 3 ? be32(f, 4) : syncsafe(f, 4);
      if (version === 4 && be32(f, 4) !== length) {
        // Old iTunes wrote v2.4 sizes the v2.3 way. A byte over 127 gives that away; otherwise trust whichever size lands on another frame.
        const plain = be32(f, 4), landsOn = async n => pos + 10 + n === end || (pos + 10 + n < end && validId(await body.bytes(pos + 10 + n, 4)));
        if (plain & 0x80808080 || (!(await landsOn(length)) && (await landsOn(plain)))) length = plain;
      }
      const start = pos + headLength;
      pos = start + length;
      if (length < 2 || pos > end) continue;

      const extra = version === 2 ? 0 : f[9];
      const packed = version === 4 ? extra & 0x0c : version === 3 ? extra & 0xc0 : 0;
      if (packed) continue;                     // compressed or encrypted: practically never seen
      const skip = version === 4 ? (extra & 0x40 ? 1 : 0) + (extra & 0x01 ? 4 : 0) : version === 3 && extra & 0x20 ? 1 : 0;
      const get = async (n = length - skip) => {
        const b = await body.bytes(start + skip, Math.min(n, length - skip));
        return version === 4 && extra & 0x02 ? resync(b) : b;
      };

      if (ID3_FIELDS[id]) tags[ID3_FIELDS[id]] ||= decodeText(await get(4096));
      else if (id === 'TDRC' || id === 'TYER' || id === 'TYE') tags.year ||= number(decodeText(await get(64)));
      else if (wantCover && (id === 'APIC' || id === 'PIC')) {
        const b = await get(), wide = b[0] === 1 || b[0] === 2;
        let i = 1, type = '';
        if (id === 'PIC') { type = { PNG: 'image/png', GIF: 'image/gif' }[ascii(b, 1, 3)] ?? 'image/jpeg'; i = 4; }
        else { while (i < b.length && b[i]) type += String.fromCharCode(b[i++]); i++; }
        const role = b[i++];
        if (wide) { while (i + 1 < b.length && (b[i] || b[i + 1])) i += 2; i += 2; }
        else { while (i < b.length && b[i]) i++; i++; }
        const rank = role === 3 ? 2 : role === 0 ? 1 : 0;       // 3 is "front cover"
        if (i < b.length && rank > coverRank) { coverRank = rank; tags.cover = picture(b.slice(i), type); }
      }
    }
    return after;
  }

  const KBPS_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const KBPS_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

  function mpegHeader(b, i) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
    const version = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3;
    const rate = b[i + 2] >> 4, freq = (b[i + 2] >> 2) & 3;
    if (version === 1 || layer !== 1 || !rate || rate === 15 || freq === 3) return null;
    const v1 = version === 3, mono = b[i + 3] >> 6 === 3;
    const kbps = (v1 ? KBPS_V1 : KBPS_V2)[rate];
    const hz = [44100, 48000, 32000][freq] / (v1 ? 1 : version === 2 ? 2 : 4);
    return {
      kbps, hz, samples: v1 ? 1152 : 576,
      length: Math.floor(((v1 ? 144000 : 72000) * kbps) / hz) + ((b[i + 2] >> 1) & 1),
      infoAt: i + 4 + (v1 ? (mono ? 17 : 32) : mono ? 9 : 17),
    };
  }

  /** Index of the first real MP3 frame at or after `from`: one whose length leads to a second frame. */
  function findFrame(b, from = 0) {
    for (let i = from; i + 4 < b.length; i++) {
      const h = mpegHeader(b, i);
      if (!h) continue;
      const next = i + h.length;
      if (next + 4 > b.length) return i;
      if (mpegHeader(b, next)?.hz === h.hz) return i;
    }
    return -1;
  }

  async function readMp3(src, tags, wantCover) {
    let start = await readId3(src, 0, tags, wantCover);
    if (start > 0) start = await readId3(src, start, tags, wantCover);     // some taggers leave two
    let b = await src.bytes(start, 8192), i = findFrame(b);
    if (i < 0) { b = await src.bytes(start, 256 * 1024); i = findFrame(b); }
    if (i >= 0) {
      const h = mpegHeader(b, i), x = h.infoAt;
      const mark = ascii(b, x, 4);
      let frames = 0;
      if ((mark === 'Xing' || mark === 'Info') && be32(b, x + 4) & 1) frames = be32(b, x + 8);
      else if (ascii(b, i + 36, 4) === 'VBRI') frames = be32(b, i + 36 + 14);
      tags.duration = frames ? (frames * h.samples) / h.hz : ((src.size - start - i) * 8) / (h.kbps * 1000);
      tags.start = start + i;
    }
    if (!tags.title || !tags.artist) {
      const t = await src.bytes(src.size - 128, 128);
      if (t.length === 128 && ascii(t, 0, 3) === 'TAG') {
        const field = (at, n) => clean(latin1.decode(t.subarray(at, at + n)).split('\0')[0]);
        tags.title ||= field(3, 30);
        tags.artist ||= field(33, 30);
        tags.album ||= field(63, 30);
        if (t[125] === 0 && t[126]) tags.track ||= String(t[126]);
      }
    }
  }

  /* ---------- FLAC, Ogg Vorbis, Opus ---------- */

  const VORBIS_FIELDS = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumArtist', TRACKNUMBER: 'track', DISCNUMBER: 'disc' };

  function vorbisComments(b, tags, wantCover) {
    let i = 4 + le32(b, 0);
    const total = le32(b, i);
    i += 4;
    for (let n = 0; n < total && i + 4 <= b.length; n++) {
      const length = le32(b, i);
      i += 4;
      if (i + length > b.length) break;         // the rest was not loaded (usually a large cover)
      const eq = b.subarray(i, i + Math.min(length, 64)).indexOf(61);
      if (eq > 0) {
        const key = ascii(b, i, eq).toUpperCase();
        const value = () => utf8.decode(b.subarray(i + eq + 1, i + length)).trim();
        if (VORBIS_FIELDS[key]) { const f = VORBIS_FIELDS[key]; tags[f] = tags[f] && f === 'artist' ? `${tags[f]}, ${value()}` : tags[f] || value(); }
        else if (key === 'DATE' || key === 'YEAR') tags.year ||= number(value());
        else if (wantCover && key === 'METADATA_BLOCK_PICTURE' && !tags.cover) {
          tags.cover = flacPicture(Uint8Array.from(atob(value()), c => c.charCodeAt(0)));
        }
      }
      i += length;
    }
  }

  function flacPicture(b) {
    let i = 4;
    const typeLength = be32(b, i), type = ascii(b, i + 4, typeLength);
    i += 4 + typeLength;
    i += 4 + be32(b, i) + 16;
    const length = be32(b, i);
    return picture(b.slice(i + 4, i + 4 + length), type);
  }

  async function readFlac(src, base, tags, wantCover) {
    let pos = base + 4;
    for (let last = false; !last && pos + 4 < src.size;) {
      const h = await src.bytes(pos, 4), type = h[0] & 127, length = be24(h, 1);
      last = h[0] > 127;
      pos += 4;
      if (type === 0) {
        const b = await src.bytes(pos, 18);
        const hz = be24(b, 10) >> 4, samples = (b[13] & 15) * 2 ** 32 + be32(b, 14);
        if (hz) tags.duration = samples / hz;
      } else if (type === 4) vorbisComments(await src.bytes(pos, length), tags, wantCover);
      else if (type === 6 && wantCover && !tags.cover) tags.cover = flacPicture(await src.bytes(pos, length));
      pos += length;
    }
  }

  async function readOgg(src, tags, wantCover) {
    // Headers live in the first two packets. A packet is split across pages into 255-byte segments.
    const packets = [[]], limit = wantCover ? 24e6 : 96e3;
    let pos = 0, gathered = 0;
    while (packets.length < 3 && pos + 27 < src.size && gathered < limit) {
      const h = await src.bytes(pos, 27 + 255);
      if (ascii(h, 0, 4) !== 'OggS') break;
      const segments = h.slice(27, 27 + h[26]);
      const size = segments.reduce((a, n) => a + n, 0);
      const data = await src.bytes(pos + 27 + h[26], size);
      let at = 0;
      for (const n of segments) {
        packets.at(-1).push(data.slice(at, at + n));
        at += n;
        if (n < 255) packets.push([]);
      }
      gathered += size;
      pos += 27 + h[26] + size;
    }
    const join = parts => { const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };
    const id = join(packets[0]), comments = join(packets[1] ?? []);
    let hz = 0, preSkip = 0;
    if (ascii(id, 0, 8) === 'OpusHead') {
      hz = 48000; preSkip = le16(id, 10);
      if (ascii(comments, 0, 8) === 'OpusTags') vorbisComments(comments.subarray(8), tags, wantCover);
    } else if (ascii(id, 1, 6) === 'vorbis') {
      hz = le32(id, 12);
      if (ascii(comments, 1, 6) === 'vorbis') vorbisComments(comments.subarray(7), tags, wantCover);
    }
    // The last page says how many samples came before its end.
    const tail = await src.bytes(Math.max(0, src.size - 65536), 65536);
    for (let i = tail.length - 27; hz && i >= 0; i--) {
      if (tail[i] === 79 && ascii(tail, i, 4) === 'OggS') {
        tags.duration = Math.max(0, le32(tail, i + 6) + le32(tail, i + 10) * 2 ** 32 - preSkip) / hz;
        break;
      }
    }
  }

  /* ---------- MP4 / M4A ---------- */

  const MP4_FIELDS = { '\xa9nam': 'title', '\xa9ART': 'artist', '\xa9alb': 'album', aART: 'albumArtist' };

  async function readMp4(src, tags, wantCover, from = 0, to = src.size, path = '') {
    let pos = from;
    while (pos + 8 <= to) {
      const h = await src.bytes(pos, 16);
      if (h.length < 8) break;
      let size = be32(h, 0), head = 8;
      const type = ascii(h, 4, 4);
      if (size === 1) { size = be32(h, 8) * 2 ** 32 + be32(h, 12); head = 16; }
      else if (size === 0) size = to - pos;
      if (size < head) break;
      const start = pos + head, end = Math.min(to, pos + size), where = path + type;

      if (where === 'moov' || where === 'moovudta') await readMp4(src, tags, wantCover, start, end, where);
      else if (where === 'moovudtameta') {
        // Usually starts with four version bytes; QuickTime files leave them out.
        const plain = ascii(await src.bytes(start + 4, 4), 0, 4) === 'hdlr';
        await readMp4(src, tags, wantCover, start + (plain ? 0 : 4), end, where);
      } else if (where === 'moovudtametailst') await readMp4(src, tags, wantCover, start, end, 'ilst/');
      else if (where === 'moovmvhd') {
        const b = await src.bytes(start, 32), wide = b[0] === 1;
        const scale = be32(b, wide ? 20 : 12), units = wide ? be32(b, 24) * 2 ** 32 + be32(b, 28) : be32(b, 16);
        if (scale) tags.duration = units / scale;
      } else if (path === 'ilst/') {
        const data = async n => (await src.bytes(start + 16, Math.min(n, end - start - 16)));
        if (MP4_FIELDS[type]) tags[MP4_FIELDS[type]] ||= clean(utf8.decode(await data(4096)));
        else if (type === '\xa9day') tags.year ||= number(utf8.decode(await data(32)));
        else if (type === 'trkn' || type === 'disk') { const b = await data(8); if (b.length >= 4) tags[type === 'trkn' ? 'track' : 'disc'] ||= String(be16(b, 2) || ''); }
        else if (type === 'covr' && wantCover && !tags.cover) tags.cover = picture((await data(Infinity)).slice());
      }
      pos += size;
    }
  }

  /* ---------- WAV ---------- */

  const WAV_FIELDS = { INAM: 'title', IART: 'artist', IPRD: 'album', ITRK: 'track' };

  async function readWav(src, tags, wantCover) {
    let pos = 12, bytesPerSecond = 0;
    while (pos + 8 <= src.size) {
      const h = await src.bytes(pos, 12), id = ascii(h, 0, 4), size = le32(h, 4), start = pos + 8;
      if (id === 'fmt ') bytesPerSecond = le32(await src.bytes(start, 16), 8);
      else if (id === 'data' && bytesPerSecond) tags.duration = Math.min(size, src.size - start) / bytesPerSecond;
      else if (id.toLowerCase() === 'id3 ') await readId3(src, start, tags, wantCover);
      else if (id === 'LIST' && ascii(h, 8, 4) === 'INFO') {
        const b = await src.bytes(start + 4, Math.min(size - 4, 65536));
        for (let i = 0; i + 8 <= b.length;) {
          const n = le32(b, i + 4), field = WAV_FIELDS[ascii(b, i, 4)];
          if (field) tags[field] ||= clean(utf8.decode(b.subarray(i + 8, i + 8 + n)));
          i += 8 + n + (n & 1);
        }
      }
      pos = start + size + (size & 1);
    }
  }

  /* ---------- Shared ---------- */

  /** Wraps cover bytes in a Blob, trusting the bytes over whatever type the tag claims. */
  function picture(b, claimed = '') {
    if (b.length < 16) return undefined;
    const type = b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg'
      : b[0] === 0x89 && b[1] === 0x50 ? 'image/png'
        : ascii(b, 0, 3) === 'GIF' ? 'image/gif'
          : ascii(b, 8, 4) === 'WEBP' ? 'image/webp'
            : claimed.includes('/') ? claimed : 'image/jpeg';
    return new Blob([b], { type });
  }

  /** Best guess from a file name: "01. Artist - Title [videoid].mp3" -> artist and title. */
  function fromName(name) {
    let s = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ');
    s = s.replace(/\s*\[[\w-]{11}\]$/, '').replace(/-(?=[\w-]*\d)(?=[\w-]*[A-Z])[\w-]{11}$/, '').trim() || s;
    const numbered = /^(?:\d-)?(0\d|\d{1,3}(?=\.|\s-\s|\)))[\s._)-]+(\S.*)$/.exec(s);
    const track = numbered ? numbered[1] : undefined;
    if (numbered) s = numbered[2];
    const split = /^(.+?)\s+[-\u2013\u2014]\s+(.+)$/.exec(s);
    return { track, artist: split ? split[1].trim() : '', title: (split ? split[2] : s).trim() };
  }

  /**
   * Reads one song. Never throws: a damaged file just falls back to its file name.
   * @returns {{title, artist, album, albumArtist, track, disc, year, duration, start, cover}}
   */
  async function readTags(blob, name, { cover = false } = {}) {
    const src = new Source(blob), tags = {};
    try {
      const b = await src.bytes(0, 12), magic = ascii(b, 0, Math.min(4, b.length));
      if (magic === 'fLaC') await readFlac(src, 0, tags, cover);
      else if (magic === 'OggS') await readOgg(src, tags, cover);
      else if (magic === 'RIFF') await readWav(src, tags, cover);
      else if (b.length >= 12 && ascii(b, 4, 4) === 'ftyp') await readMp4(src, tags, cover);
      else if (magic.startsWith('ID3') || /\.mp3$/i.test(name)) {
        await readMp3(src, tags, cover);
        if (tags.duration === undefined && magic.startsWith('ID3')) {
          const after = await readId3(src, 0, {}, false);
          if (ascii(await src.bytes(after, 4), 0, 4) === 'fLaC') await readFlac(src, after, tags, cover);
        }
      }
    } catch (error) {
      console.warn(`Could not read the tags of ${name}`, error);
    }
    const guess = fromName(name);
    if (!tags.title) { tags.title = guess.title; tags.artist ||= guess.artist; tags.track ||= guess.track; }
    return {
      title: tags.title, artist: tags.artist || '', album: tags.album || '', albumArtist: tags.albumArtist || '',
      track: number(tags.track), disc: number(tags.disc), year: tags.year,
      duration: tags.duration > 0 ? tags.duration : undefined, start: tags.start, cover: tags.cover,
    };
  }

  App.tags = { readTags, fromName, findFrame, mpegHeader };
})(window.App);
