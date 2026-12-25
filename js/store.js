/* What the app remembers between visits: settings in localStorage, the library in IndexedDB. */
(App => {
  'use strict';

  const KEY = 'afterimage';
  const DEFAULTS = {
    volume: 0.8, muted: false, shuffle: false, repeat: 'off',
    sort: 'artist', view: 'visuals',
    scene: null,                            // null until one is picked
    colours: 'auto', sensitivity: 0, showPicture: true, autoScene: 'off', slideshow: 'off',
    calm: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    musicTray: true, picturesTray: true,
    picture: null,                          // id of the chosen picture, or null for cover art
    last: null,                             // { id, time } of the song that was playing
  };

  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { /* unreadable or blocked: start fresh */ }

  let timer = 0;
  const write = () => {
    clearTimeout(timer);
    timer = 0;
    try { localStorage.setItem(KEY, JSON.stringify(values)); } catch { /* storage blocked: settings last for this visit */ }
  };
  const values = { ...DEFAULTS, ...saved };

  /** Assign to a property and it is saved shortly afterwards. */
  const settings = new Proxy(values, {
    set(target, key, value) {
      target[key] = value;
      timer ||= setTimeout(write, 300);
      return true;
    },
  });

  /** One object store holding one record per added folder. */
  const db = {
    connect() {
      return (this.connection ??= new Promise((resolve, reject) => {
        const request = indexedDB.open('afterimage', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('folders', { keyPath: 'id' });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }));
    },
    async run(mode, action) {
      const store = (await this.connect()).transaction('folders', mode).objectStore('folders');
      return new Promise((resolve, reject) => {
        const request = action(store);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        store.transaction.onabort = () => reject(store.transaction.error);
      });
    },
    all() { return this.run('readonly', s => s.getAll()); },
    put(record) { return this.run('readwrite', s => s.put(record)); },
    remove(id) { return this.run('readwrite', s => s.delete(id)); },
  };

  Object.assign(App, { settings, saveSettings: write, db });
})(window.App);
