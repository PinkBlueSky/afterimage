/* The collection: which folders were added, the songs and pictures in them, and how to open each file.
   In Chrome and Edge folders are remembered between visits. Other browsers hand over plain files that
   last until the page closes. */
(App => {
  'use strict';
  const { Emitter, pool, throttle, db } = App;
  const { readTags, fromName } = App.tags;

  const AUDIO = /\.(mp3|m4a|m4b|aac|flac|ogg|oga|opus|wav|weba|webm|mp4|m4v|mov|mkv)$/i;
  const IMAGE = /\.(jpe?g|jfif|png|gif|webp|avif|bmp|svg)$/i;
  const COVER = /^(cover|folder|front|album|albumart.*)\.(jpe?g|png|webp)$/i;
  const SKIP_FOLDER = /^\.|^\$RECYCLE\.BIN$|^System Volume Information$/i, SKIP_FILE = /^\._/;       // "._" files are macOS bookkeeping

  const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const byPath = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;

  // Songs are sorted by ready-made text keys. With thousands of songs that is about ten times faster than
  // comparing names properly each time, which matters because the visuals share the same thread.
  const word = s => (s ? plain(s).replace(/\d+/g, n => n.padStart(6, '0')) : '\uffff');         // blanks go last, "Track 2" before "Track 10"
  const digits = n => String(n ?? 0).padStart(4, '0');
  const SORTS = {
    artist: t => [word(t.artist), word(t.album), digits(t.disc), digits(t.track), word(t.title)],
    title: t => [word(t.title), word(t.artist)],
    album: t => [word(t.album), digits(t.disc), digits(t.track), word(t.title)],
    newest: t => [String(9e13 - (t.modified ?? 0)).padStart(15, '0'), word(t.title)],
    folder: t => [word(t.path)],
  };
  const SLOW = 3000;                              // ms that listing a folder may take to still be done without asking
  const ALBUM = 100;                              // more songs than this side by side aren't one album
  const parent = path => path.slice(0, path.lastIndexOf('/') + 1);

  class Locked extends Error {}

  const newFolder = (prefix, name) => ({
    id: `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, handle: null, music: true, pictures: true,
    added: Date.now(), tracks: [], images: [], covers: new Map(), state: 'ready',
  });

  /* ---------- Finding files ---------- */

  /** Visits every file under a folder handle, several folders at once. Unreadable folders are skipped. */
  async function walkHandle(root, visit) {
    let batch = [{ dir: root, path: '' }];
    while (batch.length) {
      const deeper = [];
      await pool(batch, 6, async ({ dir, path }) => {
        try {
          for await (const [name, handle] of dir.entries()) {
            if (handle.kind === 'file') { if (!SKIP_FILE.test(name)) visit(path + name); }
            else if (!SKIP_FOLDER.test(name)) deeper.push({ dir: handle, path: `${path}${name}/` });
          }
        } catch (error) {
          if (!path) throw error;
          console.warn(`Skipped ${path}`, error);
        }
      });
      batch = deeper;
    }
  }

  /** The same for browsers whose drag and drop only offers the older entry API. */
  async function walkEntry(entry, visit, path = '') {
    if (entry.isFile) return visit(path + entry.name, await new Promise((ok, no) => entry.file(ok, no)));
    const reader = entry.createReader();
    for (;;) {                                    // folders arrive in batches of up to 100
      const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!batch.length) return;
      for (const child of batch) if (!(child.isFile ? SKIP_FILE : SKIP_FOLDER).test(child.name)) await walkEntry(child, visit, child.isFile ? path : `${path}${child.name}/`);
    }
  }

  /* ---------- Library ---------- */

  class Library extends Emitter {
    folders = [];                                 // { id, name, handle, music, pictures, tracks, images, state }
    tracks = [];
    pictures = [];
    scanning = null;                              // { folder, found, done, total } while a folder is being read
    #jobs = Promise.resolve();
    #announce = throttle(() => this.#rebuild(), 1500);

    #rebuild() {
      this.tracks = this.folders.flatMap(f => f.tracks);
      this.pictures = this.folders.flatMap(f => f.images);
      this.emit('change');
    }

    get canRemember() { return Boolean(window.showDirectoryPicker); }
    get locked() { return this.folders.filter(f => f.state === 'locked'); }

    #track(folder, path, file) {
      const name = path.slice(path.lastIndexOf('/') + 1), guess = fromName(name);
      return { id: `${folder.id}/${path}`, path, title: guess.title, artist: guess.artist, album: '', tagged: false, folder, file };
    }

    #image(folder, path, file) {
      return { id: `${folder.id}/${path}`, path, title: path.slice(path.lastIndexOf('/') + 1), folder, file };
    }

    /** Loads what was remembered. Folders stay "locked" until the browser is asked for permission again. */
    async restore() {
      let records = [];
      try { records = await db.all(); } catch (error) { console.warn('The library could not be loaded', error); }
      for (const r of records.sort((a, b) => a.added - b.added)) {
        const folder = { ...r, state: 'locked', covers: new Map(r.covers) };
        folder.tracks = r.tracks.map(t => ({ ...t, id: `${r.id}/${t.path}`, folder }));
        folder.images = r.images.map(path => this.#image(folder, path));
        this.folders.push(folder);
        const permission = await r.handle.queryPermission({ mode: 'read' }).catch(() => 'prompt');
        if (permission === 'granted') { folder.state = 'ready'; this.#checkSoon(folder); }
      }
      this.#rebuild();
    }

    async #save(folder) {
      if (!folder.handle || folder.removed) return;
      const { id, name, handle, music, pictures, added, took } = folder;
      const tracks = folder.tracks.map(({ path, title, artist, album, albumArtist, track, disc, duration, start, modified, tagged }) =>
        ({ path, title, artist, album, albumArtist, track, disc, duration, start, modified, tagged }));
      try {
        await db.put({ id, name, handle, music, pictures, added, took, tracks, images: folder.images.map(i => i.path), covers: [...folder.covers] });
      } catch (error) {
        console.warn('The library could not be saved', error);
      }
    }

    /* ---------- Adding ---------- */

    async #addFolder(handle, want) {
      let { music, pictures } = want;
      for (const f of [...this.folders]) {
        if (!f.handle) continue;
        if (await f.handle.isSameEntry(handle)) {                    // already known: widen what we take from it
          Object.assign(f, { handle, state: 'ready', music: f.music || music, pictures: f.pictures || pictures });
          return void this.#queueScan(f);
        }
        if (await f.handle.resolve(handle)) {                        // inside a known folder: only take what that one doesn't
          music &&= !f.music;
          pictures &&= !f.pictures;
          if (!music && !pictures) return this.emit('problem', `“${handle.name}” is already here as part of “${f.name}”.`);
        } else if (await handle.resolve(f.handle)) {                 // around a known folder: take over from it
          if (music) Object.assign(f, { music: false, tracks: [] });
          if (pictures) Object.assign(f, { pictures: false, images: [] });
          if (!f.music && !f.pictures) this.remove(f); else this.#save(f);
        }
      }
      const folder = { ...newFolder('f', handle.name), handle, music, pictures, fresh: true };
      this.folders.push(folder);
      this.#queueScan(folder);
    }

    /** Files without a folder to remember them by. `list` holds { path, file }. Returns their { songs, pictures }, and how many are new. */
    #addLoose(name, list, { music, pictures }) {
      let folder = this.folders.find(f => !f.handle && f.name === name);
      if (!folder) this.folders.push((folder = newFolder('s', name)));
      const known = new Map([...folder.tracks, ...folder.images].map(i => [i.id, i])), found = { songs: [], pictures: [], fresh: 0 };
      for (const { path, file } of list) {
        if (COVER.test(path.slice(path.lastIndexOf('/') + 1))) folder.covers.set(parent(path), { path, file });
        const song = music && AUDIO.test(path);
        if (!song && !(pictures && IMAGE.test(path))) continue;
        const made = song ? this.#track(folder, path, file) : this.#image(folder, path, file);
        made.id += `?${file.size}-${file.lastModified}`;       // different files may share a name
        found[song ? 'songs' : 'pictures'].push(known.get(made.id) ?? made);
        if (known.has(made.id)) continue;
        known.set(made.id, made);
        found.fresh++;
        (song ? folder.tracks : folder.images).push(made);
      }
      if (!folder.tracks.length && !folder.images.length) this.folders.splice(this.folders.indexOf(folder), 1);
      this.#rebuild();
      this.#queueTags(folder);
      return found;
    }

    /** Opens the browser's folder picker. Returns false if the person changed their mind. */
    async pickFolder(want) {
      try {
        const handle = await window.showDirectoryPicker({ id: want.music ? 'music' : 'pictures', startIn: want.music ? 'music' : 'pictures' });
        await this.#addFolder(handle, want);
        return true;
      } catch (error) {
        if (error.name === 'AbortError') return false;
        throw error;
      }
    }

    /** From an <input type="file">, with or without webkitdirectory. Returns { songs, pictures, fresh }. */
    addFiles(files, want) {
      const list = [...files].map(file => ({ path: file.webkitRelativePath?.split('/').slice(1).join('/') || file.name, file }));
      const top = files[0]?.webkitRelativePath?.split('/')[0];
      return this.#addLoose(top || 'Dropped files', list.filter(({ path }) => { const parts = path.split('/'); return !SKIP_FILE.test(parts.pop()) && !parts.some(p => SKIP_FOLDER.test(p)); }), want);
    }

    /** From drag and drop. Call it straight from the event: the browser forgets the items afterwards. Returns { songs, pictures, fresh, folders, blocked }. */
    async addDropped(transfer) {
      const want = { music: true, pictures: true }, items = [...transfer.items].filter(i => i.kind === 'file');
      const found = await Promise.all(items.map(async item => {
        const file = item.getAsFile(), entry = item.webkitGetAsEntry?.();       // must be read before anything is awaited
        const handle = await item.getAsFileSystemHandle?.().catch(() => null);
        return { file, entry, handle };
      }));
      const loose = [], result = { songs: [], pictures: [], fresh: 0, folders: 0 };
      const add = (name, list) => {
        const { songs, pictures, fresh } = this.#addLoose(name, list, want);
        result.songs.push(...songs);
        result.pictures.push(...pictures);
        result.fresh += fresh;
      };
      for (const { file, entry, handle } of found) {
        if (handle?.kind === 'directory') { result.folders++; await this.#addFolder(handle, want); }
        else if (entry?.isDirectory) {
          const list = [];
          try { await walkEntry(entry, (path, f) => list.push({ path, file: f })); } catch { result.blocked = true; }     // Brave refuses all folders, Chrome and Edge only a few such as Downloads
          if (list.length) add(entry.name, list);
        } else if (file) loose.push({ path: file.name, file });
      }
      if (loose.length) add('Dropped files', loose);
      return result;
    }

    remove(folder) {
      this.folders = this.folders.filter(f => f !== folder);
      folder.removed = true;
      if (folder.handle) db.remove(folder.id).catch(error => console.warn(error));
      this.#rebuild();
    }

    /* ---------- Reading ---------- */

    /** Folders are read one after another, so a disk is never asked for everything at once. */
    #queue(folder, job) {
      this.#jobs = this.#jobs.then(job).catch(error => {
        if (this.#withdrawn(folder, error)) return;
        console.warn(error);
        this.emit('problem', `“${folder.name}” could not be read. Is its drive connected?`);
      }).finally(() => { this.scanning = null; this.emit('progress'); });
      return this.#jobs;
    }
    #queueScan(folder) { return this.#queue(folder, () => this.#scan(folder)); }
    #queueTags(folder) { return this.#queue(folder, () => this.#readAllTags(folder)); }

    /**
     * Browsers can't open any file while they list a folder, which for a big one on a hard disk takes minutes.
     * So a remembered folder is only checked for changes by itself if that is quick, and after the first song had time to open.
     */
    #checkSoon(folder) { setTimeout(() => (folder.took > SLOW ? this.#queueTags(folder) : this.#queueScan(folder)), 2500); }

    /** Looks for added, removed and edited files. */
    rescan(folder) {
      for (const t of folder.tracks) t.recheck = true;
      return this.#queueScan(folder);
    }

    async #scan(folder) {
      if (folder.removed || folder.state !== 'ready') return;
      const began = performance.now();
      this.scanning = { folder, found: 0, done: 0, total: 0, began };
      this.emit('progress');
      const songs = [], images = [], covers = new Map(), known = new Map([...folder.tracks, ...folder.images].map(item => [item.path, item]));
      if (folder.fresh) folder.covers = covers;
      let saved = -Infinity;
      // What is new is shown and remembered along the way, so that closing the app halfway through a slow disk loses nothing.
      const take = (item, found, listed) => {
        found.push(item);
        if (known.has(item.path)) return;
        listed.push(item);
        this.#announce();
        if (performance.now() - saved > 15000) { saved = performance.now(); this.#save(folder); }
      };
      await walkHandle(folder.handle, path => {
        const name = path.slice(path.lastIndexOf('/') + 1);
        if (folder.music && AUDIO.test(name)) take(known.get(path) ?? this.#track(folder, path), songs, folder.tracks);
        else if (folder.pictures && IMAGE.test(name)) take(known.get(path) ?? this.#image(folder, path), images, folder.images);
        if (COVER.test(name)) covers.set(parent(path), { path });
        this.scanning.found = songs.length + images.length;
        if (this.scanning.found % 100 === 0) this.emit('progress');
      });
      if (folder.fresh && !songs.length && !images.length) {
        this.emit('problem', `No ${folder.music ? 'songs' : ''}${folder.music && folder.pictures ? ' or ' : ''}${folder.pictures ? 'pictures' : ''} found in “${folder.name}”, so it wasn't added.`);
        return this.remove(folder);
      }
      folder.fresh = false;
      Object.assign(folder, { took: performance.now() - began, tracks: songs, images: images.sort((a, b) => byPath(a.path, b.path)), covers });
      this.#rebuild();
      await this.#save(folder);
      await this.#readAllTags(folder);
    }

    async #readAllTags(folder) {
      const todo = folder.tracks.filter(t => !t.tagged || t.recheck);
      this.scanning = todo.length ? { folder, done: 0, total: todo.length } : null;
      let saved = performance.now();
      await pool(todo, 8, async track => {
        if (folder.removed) return;
        try {
          const file = await this.file(track, { ask: false }), unchanged = track.recheck && track.tagged === true && track.modified === file.lastModified;
          if (!unchanged) this.#describe(track, file, await readTags(file, file.name));
          track.recheck = undefined;
        } catch (error) {
          if (!(error instanceof Locked)) track.tagged = 'failed';       // moved or unreadable: leave the file name as its title
        }
        this.scanning.done++;
        if (this.scanning.done % 25 === 0) this.emit('progress');
        this.#announce();
        if (performance.now() - saved > 15000) { saved = performance.now(); this.#save(folder); }
      });
      if (todo.length) { this.#rebuild(); await this.#save(folder); }
    }

    #describe(track, file, { cover, ...details }) {
      Object.assign(track, details, { modified: file.lastModified, tagged: true, text: undefined, keys: undefined });
    }

    /**
     * The actual file behind a song or picture. If the folder is still locked and `ask` is true the browser
     * asks for permission, which it only allows in response to a click or key press.
     */
    async file(item, { ask = true } = {}) {
      if (item.file) return item.file;
      if (!(await this.unlock(item.folder, ask))) throw new Locked(item.folder.name);
      try {
        return await this.#open(item.folder, item.path);
      } catch (error) {
        throw this.#withdrawn(item.folder, error) ? new Locked(item.folder.name) : error;
      }
    }

    /** Browsers can take their permission back while the app is open. The folder then has to be asked for again. */
    #withdrawn(folder, error) {
      if (error.name !== 'NotAllowedError') return false;
      if (folder.state === 'ready') { folder.state = 'locked'; this.emit('change'); }
      return true;
    }

    async #open(folder, path) {
      const parts = path.split('/'), name = parts.pop();
      let dir = folder.handle;
      for (const p of parts) dir = await dir.getDirectoryHandle(p);
      return (await dir.getFileHandle(name)).getFile();
    }

    async unlock(folder, ask = true) {
      if (folder.state === 'ready') return true;
      let permission = await folder.handle.queryPermission({ mode: 'read' });
      if (permission !== 'granted' && ask) permission = await folder.handle.requestPermission({ mode: 'read' }).catch(() => 'prompt');
      if (permission !== 'granted') return false;
      if (folder.state !== 'ready') { folder.state = 'ready'; this.emit('change'); this.#checkSoon(folder); }
      return true;
    }

    /** Asks for every locked folder. Chrome usually covers them all with one question. */
    async unlockAll() {
      for (const folder of this.locked) await this.unlock(folder);
      return !this.locked.length;
    }

    /**
     * Looks inside a song that is about to play. Fills in its details in case the scan hasn't reached it yet,
     * and returns its cover: embedded art, or else an image called cover, folder or front in its album's folder.
     */
    async inspect(track, file) {
      const tags = await readTags(file, file.name, { cover: true });
      if (track.tagged !== true) { this.#describe(track, file, tags); this.#announce(); }
      if (tags.cover) return tags.cover;
      const dir = parent(track.path), beside = track.folder.covers?.get(dir);
      if (!beside || track.folder.tracks.filter(t => parent(t.path) === dir).length > ALBUM) return null;
      return beside.file ?? this.#open(track.folder, beside.path).catch(() => null);
    }

    /* ---------- Searching and sorting ---------- */

    view(query, sort) {
      const words = plain(query).split(/\s+/).filter(Boolean);
      const list = words.length
        ? this.tracks.filter(t => { t.text ??= plain(`${t.title} ${t.artist} ${t.album} ${t.path}`); return words.every(w => t.text.includes(w)); })
        : [...this.tracks];
      const key = t => ((t.keys ??= {})[sort] ??= (SORTS[sort] ?? SORTS.artist)(t).join('\u0001'));
      return list.sort((a, b) => { const x = key(a), y = key(b); return x < y ? -1 : x > y ? 1 : 0; });
    }
  }

  Object.assign(App, { Library, Locked });
})(window.App);
