/* Puts the app together: connects the library, player, visuals and pictures to the page. */
(App => {
  'use strict';
  const { $, el, icon, settings, clamp, count, formatTime, color, pictures } = App, { SCENES } = App.scenes;

  const library = new App.Library(), player = new App.Player(library), stage = new App.Stage($('#canvas')), viewer = new App.Viewer($('#viewer'));
  const waveform = new App.Waveform($('#wave'), $('#waveTip'), player), thumbnails = new pictures.Thumbnails(item => library.file(item, { ask: false }));
  let ears = new App.dsp.Listener(player.sampleRate);
  const { body } = document;

  /* ---------- Messages ---------- */

  function toast(message) {
    const note = el('div', { class: 'toast' }, message);
    $('#toasts').append(note);
    while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
    setTimeout(() => note.remove(), 3000 + message.length * 45);
  }
  player.on('problem', toast);
  library.on('problem', toast);

  /* ---------- Icons ---------- */

  const setIcon = (button, name, label, shortcut) => {
    button.replaceChildren(icon(name));
    if (label) { button.setAttribute('aria-label', label); button.title = shortcut ? `${label} (${shortcut})` : label; }
  };
  for (const [id, name] of Object.entries({ songFolders: 'folder', pictureFolders: 'folder', addMusic: 'add', addPictures: 'add', settings: 'settings', keys: 'keys', previous: 'previous', next: 'next', shuffle: 'shuffle', pictureBack: 'back', pictureForward: 'forward', rotate: 'rotate' })) setIcon($(`#${id}`), name);
  setIcon($('#shortcuts .icon-button'), 'close');

  /* ---------- Colours ---------- */

  let hue = 278, accentHue = 28, picturePalette = null;
  const nearest = (from, to) => from + ((((to - from + 540) % 360) + 360) % 360) - 180;         // turn the short way round

  function applyColours() {
    const palette = color.PRESETS[settings.colours] ?? picturePalette ?? color.PRESETS.dusk, style = document.documentElement.style;
    hue = nearest(hue, palette.hue);
    accentHue = nearest(accentHue, palette.accent.h);
    for (const [name, value] of Object.entries({ '--hue': hue, '--tint': palette.tint, '--accent-c': palette.accent.C, '--accent-h': accentHue })) style.setProperty(name, value.toFixed(3));
    stage.setPalette(palette);
    waveform.palette = palette;
  }

  /* ---------- The current picture ---------- */

  const COVER = { id: 'cover', title: 'Cover art' };
  let chosen = COVER, cover = null, coverUrl = null, pictureJob = 0, opening = Promise.resolve();

  function showPicture(picture) {
    picturePalette = picture.palette;
    stage.setPicture(picture);
    viewer.show(picture);
    applyColours();
    describePicture();
  }

  /** Makes a picture (or the cover) the one on stage. False means it couldn't be opened. */
  async function choose(item, { quiet = false } = {}) {
    const job = ++pictureJob, from = chosen;
    chosen = item;
    grid.mark(item);
    if (item === COVER) { settings.picture = null; showPicture(cover); return true; }
    try {
      const file = await library.file(item, { ask: !quiet });
      // One at a time: holding an arrow key down skips pictures instead of queueing them all up.
      const picture = await (opening = opening.catch(() => {}).then(() => job === pictureJob && pictures.open(file)));
      if (job !== pictureJob) return true;
      settings.picture = item.id;
      showPicture(Object.assign(picture, { name: item.title }));
    } catch (error) {
      if (job !== pictureJob) return true;
      chosen = from;
      grid.mark(from);
      if (!quiet) toast(error instanceof App.Locked ? `“${error.message}” needs your permission before it can be shown.` : `“${item.title}” can't be opened.`);
      return false;
    }
    return true;
  }

  /** The next or previous picture, passing over files that turn out to be damaged. */
  async function stepPicture(by, { automatic = false } = {}) {
    const list = library.pictures;
    let at = list.indexOf(chosen);
    if (at < 0 && by < 0) at = 0;
    for (let tries = Math.min(list.length, 6); tries > 0; tries--) {
      at = (at + by + list.length) % list.length;
      const locked = list[at].folder.state === 'locked';
      if (automatic && locked) return;
      grid.reveal(at + 1);
      if ((await choose(list[at], { quiet: !locked })) || locked) return;
    }
  }

  function describePicture() {
    const list = library.pictures, at = list.indexOf(chosen), song = player.current;
    const name = chosen === COVER ? (song ? `Cover art for ${song.title}` : 'Cover art') : chosen.title;
    $('#pictureName').replaceChildren(name, ...(at >= 0 ? [el('small', {}, `${(at + 1).toLocaleString()} of ${list.length.toLocaleString()}`)] : []));
    $('#pictureBack').disabled = $('#pictureForward').disabled = !list.length;
  }

  /** The song's own art, or artwork drawn from its name when it has none. */
  async function showCover(track, blob) {
    let next = blob && (await pictures.open(blob).catch(() => null));
    next ??= pictures.artwork(track.album ? `${track.albumArtist || track.artist} ${track.album}` : `${track.artist} ${track.title}`);
    next.blob ??= await new Promise(done => next.sharp.toBlob(done));
    if (player.current !== track) return;
    cover = Object.assign(next, { name: `Cover art for ${track.title}` });
    if (coverUrl) setTimeout(URL.revokeObjectURL, 3000, coverUrl);        // Windows may still be fetching it for its own overlay
    coverUrl = URL.createObjectURL(cover.blob);
    $('#cover').src = coverUrl;
    $('#cover').hidden = false;
    if (navigator.mediaSession?.metadata) navigator.mediaSession.metadata.artwork = [{ src: coverUrl, type: cover.blob.type }];
    if (chosen === COVER) showPicture(cover);
    listPictures();
  }

  /* ---------- Song list ---------- */

  const songs = new App.VirtualList($('#songs'), {
    row: 54,
    create: () => el('div', { class: 'song' }, el('span', { class: 'title' }), el('span', { class: 'artist' }), el('span', { class: 'length' })),
    update(cell, track) {
      const [title, artist, length] = cell.children;
      title.textContent = track.title;
      artist.textContent = track.artist || (track.tagged ? 'Unknown artist' : '');
      length.textContent = track.duration ? formatTime(track.duration) : '';
      const now = track === player.current;
      cell.classList.toggle('now', now);
      cell.setAttribute('aria-selected', now);
    },
    activate: (track, index) => player.playFrom(songs.items, index),
  });

  let held = false;
  /** While a folder is being read, songs keep moving up and down the list. Not under the pointer, though, or the wrong one gets clicked. */
  function songsChanged() {
    held = Boolean(library.scanning && songs.items.length && $('#songs').matches(':hover'));
    if (!held) listSongs();
  }
  $('#songs').addEventListener('pointerleave', () => { if (held) listSongs(); });

  function listSongs() {
    held = false;
    const query = $('#search').value.trim(), list = library.view(query, settings.sort), total = library.tracks.length;
    songs.set(list);
    $('#songCount').textContent = !total ? '' : query ? `${list.length.toLocaleString()} of ${total.toLocaleString()}` : total.toLocaleString();
    $('#noMusic').hidden = total > 0;
    $('#noMatches').hidden = !total || list.length > 0;
    $('#noMatches p').textContent = `Nothing in your music matches “${query}”.`;
    $('#songs').hidden = !list.length;
    $('.find').hidden = !total;
  }
  $('#search').addEventListener('input', () => { listSongs(); $('#songs').scrollTop = 0; });
  $('#search').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' && songs.items.length) { e.preventDefault(); $('#songs').focus(); songs.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' })); }
    else if (e.key === 'Enter' && songs.items.length && $('#search').value.trim()) player.playFrom(songs.items, 0);
    else if (e.key === 'Escape') { clearSearch(); $('#search').blur(); }
  });
  function clearSearch() { if ($('#search').value) { $('#search').value = ''; listSongs(); } }
  $('#noMatches button').addEventListener('click', () => { clearSearch(); $('#search').focus(); });
  $('#sort').value = settings.sort;
  $('#sort').addEventListener('change', e => { settings.sort = e.target.value; listSongs(); $('#songs').scrollTop = 0; });

  $('#now').addEventListener('click', () => {
    if (!body.classList.contains('music-on')) toggleTray('music');
    if (!songs.items.includes(player.current)) clearSearch();
    songs.reveal(songs.items.indexOf(player.current), true);
  });

  /* ---------- Picture grid ---------- */

  const grid = new App.VirtualList($('#grid'), {
    tile: 92, gap: 6, pad: 14,
    create: () => el('div', { class: 'tile' }),
    update(cell, item) {
      cell.classList.toggle('chosen', item === chosen);
      cell.setAttribute('aria-selected', item === chosen);
      cell.setAttribute('aria-label', item.title);
      cell.title = item.title;
      const key = item === COVER ? `cover ${coverUrl}` : item.id + item.folder.state;
      if (cell.shows === key) return;
      cell.shows = key;
      if (item === COVER) return cell.replaceChildren(...(coverUrl ? [el('img', { src: coverUrl, alt: '' })] : []), el('span', { class: 'label' }, item.title));
      cell.replaceChildren();
      if (item.folder.state === 'locked') return;
      const wanted = () => {
        if (cell.shows !== key) return false;
        if (!cell.isConnected) cell.shows = null;       // scrolled away before its turn: ask again if it comes back
        return cell.isConnected;
      };
      thumbnails.request(item, wanted, url => cell.replaceChildren(url ? el('img', { src: url, alt: '' }) : el('span', { class: 'broken' }, item.title)));
    },
    follow: true,
    activate(item) { choose(item); if (!player.current && settings.view === 'visuals' && item !== COVER) setView('picture'); },
    open: () => setView('picture'),
  });

  function listPictures() {
    const total = library.pictures.length;
    $('#grid').hidden = !total && !coverUrl;
    $('#grid').classList.toggle('single', !total);
    grid.set([COVER, ...library.pictures]);
    $('#pictureCount').textContent = total ? total.toLocaleString() : '';
    $('#noPictures').hidden = total > 0;
    $('.slideshow').hidden = !total;
    describePicture();
  }

  /* ---------- Adding and managing folders ---------- */

  const wants = kind => ({ music: kind === 'music', pictures: kind === 'pictures' });
  let choosing = null;

  async function addFolder(kind) {
    if (!library.canRemember) return chooseFiles(kind, true);
    try { await library.pickFolder(wants(kind)); } catch (error) { console.warn(error); toast('That folder could not be opened. Try a folder inside it instead.'); }
  }
  function chooseFiles(kind, folder = false) {
    const input = $('#fileInput');
    choosing = kind;
    input.value = '';
    input.toggleAttribute('webkitdirectory', folder);
    input.accept = folder ? '' : kind === 'music' ? 'audio/*,video/*,.opus,.m4b' : 'image/*';
    input.click();
  }
  $('#fileInput').addEventListener('change', e => { if (e.target.files.length) receive(library.addFiles(e.target.files, wants(choosing))); });
  $('#addMusic').addEventListener('click', () => addFolder('music'));
  $('#addPictures').addEventListener('click', () => addFolder('pictures'));
  for (const b of document.querySelectorAll('[data-add]')) b.addEventListener('click', () => { $('#folderMenu').hidePopover(); addFolder(b.dataset.add); });
  for (const b of document.querySelectorAll('[data-files]')) b.addEventListener('click', () => chooseFiles(b.dataset.files));

  /** Loose files were added: say how long they last, and play or show them. */
  function receive({ songs: s, pictures: p, fresh, folders = 0, blocked = false }) {
    if (blocked) return toast(library.canRemember ? 'Your browser protects that folder. Add a folder inside it, or drop the files themselves.' : 'This browser can\'t open dropped folders. Use the + button above the list instead.');
    if (!s.length && !p.length) { if (!folders) toast('Nothing to add there. Afterimage opens common music and image files.'); return; }
    const what = [s.length && count(s.length, 'song'), p.length && count(p.length, 'picture')].filter(Boolean).join(' and ');
    if (fresh) toast(`Added ${what} until you close the app. ${library.canRemember ? 'Add a folder instead to keep it.' : 'Chrome and Edge can remember folders between visits.'}`);
    if (p.length) { choose(p[0]); if (!s.length && !player.playing) setView('picture'); }
    // Browsers don't allow sound before the first click or key press, and dropping a file isn't one.
    if (s.length) { if (navigator.userActivation?.hasBeenActive ?? true) player.playNow(s); else player.cue(s[0], s); }
  }

  const folderRows = new WeakMap();
  function folderRow(folder) {
    if (!folderRows.has(folder)) {
      const again = el('button', { class: 'icon-button', 'aria-label': `Rescan ${folder.name}`, title: 'Look for changes', onclick: async () => { if (await library.unlock(folder)) library.rescan(folder); } }, icon('refresh'));
      const remove = el('button', { class: 'icon-button', 'aria-label': `Remove ${folder.name}`, title: 'Remove from the app (files are not deleted)', onclick: () => library.remove(folder) }, icon('close'));
      folderRows.set(folder, el('li', {}, el('div', {}, el('strong', {}, folder.name), el('small')), folder.handle ? again : el('span'), remove));
    }
    const row = folderRows.get(folder), what = [folder.tracks.length && count(folder.tracks.length, 'song'), folder.images.length && count(folder.images.length, 'picture')].filter(Boolean).join(', ');
    $('small', row).textContent = (what || (library.scanning?.folder === folder ? 'Looking…' : 'Nothing found')) + (folder.handle ? '' : ', this visit only');
    return row;
  }
  function listFolders() {
    const list = $('#folderList'), rows = library.folders.length ? library.folders.map(folderRow) : [el('li', {}, el('small', {}, 'No folders added yet.'))];
    if (rows.length !== list.children.length || rows.some((row, i) => row !== list.children[i])) list.replaceChildren(...rows);       // a button must not be swapped in the middle of a click
  }

  function showLocked() {
    for (const [tray, items] of [['#music', 'tracks'], ['#pictures', 'images']]) {
      const locked = library.locked.filter(folder => folder[items].length), notice = $(`${tray} .notice`);
      notice.hidden = !locked.length;
      if (locked.length) $('p', notice).textContent = `Your browser needs your permission to read ${locked.length === 1 ? `“${locked[0].name}”` : `these ${locked.length} folders`} again.`;
    }
  }
  for (const b of document.querySelectorAll('.notice button')) b.addEventListener('click', () => library.unlockAll());

  library.on('progress', () => {
    const s = library.scanning, line = $('#scan');
    line.hidden = !s;
    if (!s) { if (held) listSongs(); return; }
    line.textContent = s.total ? `Reading song details: ${s.done.toLocaleString()} of ${s.total.toLocaleString()}` : `Looking through “${s.folder.name}”${s.found ? `: ${s.found.toLocaleString()} found` : ''}${performance.now() - s.began > 5000 ? '. Songs can play once this is done.' : ''}`;
    line.style.setProperty('--done', `${s.total ? (100 * s.done) / s.total : 0}%`);
  });
  library.on('change', () => {
    const alive = new Set(library.tracks);
    player.prune(track => alive.has(track));
    if (chosen !== COVER && !library.pictures.includes(chosen)) choose(COVER);
    songsChanged(); listPictures(); listFolders(); showLocked(); showTransport();
    player.preload();
    if (library.folders.length) $('#welcome').hidden = true;
  });

  // Drag and drop, and pasting a picture
  window.addEventListener('dragstart', e => e.preventDefault());       // the app's own images shouldn't look like dropped files
  let dragging = 0;
  const hasFiles = e => e.dataTransfer?.types.includes('Files');
  window.addEventListener('dragenter', e => { if (hasFiles(e)) { dragging++; $('#drop').hidden = false; } });
  window.addEventListener('dragleave', e => { if (hasFiles(e) && --dragging <= 0) { dragging = 0; $('#drop').hidden = true; } });
  window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragging = 0;
    $('#drop').hidden = true;
    receive(await library.addDropped(e.dataTransfer));
  });
  window.addEventListener('paste', e => {
    const images = [...(e.clipboardData?.files ?? [])].filter(f => f.type.startsWith('image/'));
    if (!images.length) return;
    const stamp = Date.now(), named = images.map((f, i) => new File([f], `Pasted ${new Date(stamp + i).toLocaleTimeString()}.${f.type.split('/')[1].replace('svg+xml', 'svg')}`, { type: f.type }));
    receive(library.addFiles(named, wants('pictures')));
  });

  $('#demo').addEventListener('click', async e => {
    const button = e.currentTarget;
    button.disabled = true;
    button.textContent = 'Composing…';
    try {
      const [song, images] = await Promise.all([App.demo.track(), App.demo.pictures()]);
      const added = library.addFiles([song, ...images], { music: true, pictures: true });
      choose(added.pictures[1]);
      await player.playFrom(added.songs, 0);
    } finally {
      button.disabled = false;
      button.textContent = 'Try the demo';
    }
  });

  /* ---------- Transport ---------- */

  function showTransport() {
    const { playing, current } = player, any = Boolean(current) || library.tracks.length > 0;
    setIcon($('#play'), playing ? 'pause' : 'play', playing ? 'Pause' : 'Play', 'Space');
    $('#play').disabled = $('#previous').disabled = $('#next').disabled = !any;
    if (navigator.mediaSession) navigator.mediaSession.playbackState = playing ? 'playing' : current ? 'paused' : 'none';
    document.title = current && playing ? `${current.title}${current.artist ? ` by ${current.artist}` : ''}` : 'Afterimage';
  }

  /** Play, or start somewhere sensible if no song has been picked yet. */
  function playOrPause() {
    if (player.current) return player.toggle();
    const list = songs.items.length ? songs.items : library.tracks;
    if (list.length) player.playFrom(list, settings.shuffle ? Math.floor(Math.random() * list.length) : 0);
  }
  const step = by => (player.current ? (by > 0 ? player.next() : player.previous()) : playOrPause());

  /** Notes the song and position for next time. Loose files can't be reopened, so they are left out. */
  const remember = () => { if (player.current && !player.current.file) settings.last = { id: player.current.id, time: player.time }; };
  player.on('state', () => { showTransport(); keepAwake(); remember(); });
  function describeSong({ title, artist, album }) {
    $('#title').textContent = title;
    $('#artist').textContent = [artist, album].filter(Boolean).join(', ');
    $('#now').disabled = false;
    if (navigator.mediaSession) navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album });
    describePicture();
  }
  player.on('track', track => {
    if (!settings.scene && stage.sceneId === 'dust') showScene('ring');
    describeSong(track);
    waveform.clear();
    songs.refresh();
    showTransport();
    remember();
    setTimeout(() => { if (player.current === track && player.opening && library.scanning && !library.scanning.total) toast('Your browser is still looking through a folder. This song starts when that is done.'); }, 1500);
    if (!player.playing) return;                    // the first song keeps the scene and picture that are there
    if (settings.autoScene === 'song') nextScene();
    if (settings.slideshow === 'song') stepPicture(1, { automatic: true });
  });
  player.on('file', async ({ track, file }) => {
    const known = track.tagged === true, blob = await library.inspect(track, file);
    if (player.current !== track) return;
    if (!known) { describeSong(track); showTransport(); }
    waveform.load(file, track);
    showCover(track, blob);
  });

  $('#play').addEventListener('click', playOrPause);
  $('#next').addEventListener('click', () => step(1));
  $('#previous').addEventListener('click', () => step(-1));

  function showModes() {
    $('#shuffle').setAttribute('aria-pressed', settings.shuffle);
    $('#repeat').setAttribute('aria-pressed', settings.repeat !== 'off');
    setIcon($('#repeat'), settings.repeat === 'one' ? 'repeat-one' : 'repeat', { off: 'Repeat: off', all: 'Repeat: all songs', one: 'Repeat: this song' }[settings.repeat], 'R');
  }
  const toggleShuffle = () => { player.setShuffle(!settings.shuffle); showModes(); };
  const cycleRepeat = () => { settings.repeat = { off: 'all', all: 'one', one: 'off' }[settings.repeat]; showModes(); };
  $('#shuffle').addEventListener('click', toggleShuffle);
  $('#repeat').addEventListener('click', cycleRepeat);

  const fill = input => input.style.setProperty('--fill', `${(100 * (input.value - input.min)) / (input.max - input.min)}%`);
  function setVolume(volume, muted = false) {
    settings.volume = clamp(volume);
    settings.muted = muted;
    player.applyVolume();
    $('#volume').value = muted ? 0 : settings.volume;
    fill($('#volume'));
    setIcon($('#mute'), silent() ? 'muted' : 'volume', silent() ? 'Unmute' : 'Mute', 'M');
  }
  const silent = () => settings.muted || !settings.volume;
  $('#volume').addEventListener('input', e => setVolume(Number(e.target.value)));
  $('#mute').addEventListener('click', () => setVolume(settings.volume || 0.5, !silent()));
  $('.extras').addEventListener('wheel', e => { e.preventDefault(); setVolume(settings.volume - Math.sign(e.deltaY) * 0.04); }, { passive: false });

  /* ---------- Stage: view, scenes, trays ---------- */

  const sceneButtons = SCENES.map(({ id, name }, i) => el('button', { title: `${name} (${i + 1})`, onclick: () => pickScene(id) }, name));
  $('#scenes').append(...sceneButtons);

  function pickScene(id) {
    settings.scene = id;
    if (settings.view !== 'visuals') setView('visuals');
    showScene(id);
  }
  function showScene(id) {
    stage.setScene(id);
    sceneClock = 0;
    SCENES.forEach((s, i) => sceneButtons[i].setAttribute('aria-pressed', s.id === id));
    sceneButtons[SCENES.findIndex(s => s.id === id)].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    drawAxis(SCENES.find(s => s.id === id).axis);
    if (!player.current && chosen === COVER) showPicture(cover = id === 'dust' ? (idle.wordmark ??= wordmark()) : (idle.artwork ??= pictures.artwork('Afterimage')));
  }
  const idle = {};                                 // what the stage shows before the first song: the app's name in Dust, artwork elsewhere
  const nextScene = () => showScene(SCENES[(SCENES.findIndex(s => s.id === stage.sceneId) + 1) % SCENES.length].id);

  /** Frequency labels for the two scenes that are honest measurements. */
  function drawAxis(direction) {
    const axis = $('#axis');
    axis.className = direction ?? '';
    axis.replaceChildren(...(!direction ? [] : [50, 100, 200, 500, 1000, 2000, 5000, 10000].map(hz => {
      const at = App.dsp.hzBand(hz) * 100;
      return el('span', { style: direction === 'x' ? `left:${5 + at * 0.9}%` : `bottom:${at}%` }, hz < 1000 ? `${hz} Hz` : `${hz / 1000} kHz`);
    })));
    trimAxis();
  }
  /** Leaves out the labels that would sit under the buttons at the top or, in full screen, under the deck. */
  function trimAxis() {
    const top = $('.strip').getBoundingClientRect().bottom - 30, bottom = $('#deck').getBoundingClientRect().top;
    for (const label of $('#axis').children) {
      const box = label.getBoundingClientRect();
      label.style.visibility = box.top < top || box.bottom > bottom ? 'hidden' : '';
    }
  }

  function setView(view) {
    settings.view = view;
    body.dataset.view = view;
    $('#viewer').hidden = view !== 'picture';
    for (const b of document.querySelectorAll('[data-view]:not(body)')) b.setAttribute('aria-pressed', b.dataset.view === view);
    if (view === 'picture') viewer.fit();
  }
  for (const b of document.querySelectorAll('.switch button')) b.addEventListener('click', () => setView(b.dataset.view));
  $('#pictureBack').addEventListener('click', () => stepPicture(-1));
  $('#pictureForward').addEventListener('click', () => stepPicture(1));
  $('#fit').addEventListener('click', () => viewer.fit());
  $('#actual').addEventListener('click', () => viewer.actual());
  $('#rotate').addEventListener('click', () => viewer.rotate());

  // In full screen and in small windows the trays float over the stage and start closed.
  const small = window.matchMedia('(max-width: 1099px)'), floating = { music: false, pictures: false };
  const immersed = () => Boolean(document.fullscreenElement);
  const floats = () => immersed() || small.matches;
  function layout() {
    for (const tray of ['music', 'pictures']) {
      const on = floats() ? floating[tray] : settings[`${tray}Tray`], button = $(tray === 'music' ? '#toggleMusic' : '#togglePictures');
      body.classList.toggle(`${tray}-on`, on);
      button.setAttribute('aria-pressed', on);
      setIcon(button, tray === 'music' ? 'music' : 'picture', `${on ? 'Hide' : 'Show'} ${tray}`, tray === 'music' ? 'L' : 'I');
    }
    body.classList.toggle('immersive', immersed());
    setIcon($('#full'), immersed() ? 'shrink' : 'expand', immersed() ? 'Exit full screen' : 'Full screen', 'F');
  }
  function toggleTray(tray) {
    if (floats()) {
      floating[tray] = !floating[tray];
      if (floating[tray] && small.matches) floating[tray === 'music' ? 'pictures' : 'music'] = false;
    } else settings[`${tray}Tray`] = !settings[`${tray}Tray`];
    layout();
  }
  function togglePanels() {
    const open = floats() ? floating.music || floating.pictures : settings.musicTray || settings.picturesTray;
    if (floats()) Object.assign(floating, { music: !open, pictures: !open && !small.matches });
    else settings.musicTray = settings.picturesTray = !open;
    layout();
  }
  const toggleFull = () => (immersed() ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => toast('Full screen is not available here.')));
  $('#toggleMusic').addEventListener('click', () => toggleTray('music'));
  $('#togglePictures').addEventListener('click', () => toggleTray('pictures'));
  $('#full').addEventListener('click', toggleFull);
  /** Puts away trays that float over the stage. */
  function closeTrays() { floating.music = floating.pictures = false; layout(); }
  $('#stage').addEventListener('click', e => { if (small.matches && !e.target.closest('.strip')) closeTrays(); });
  $('#stage').addEventListener('dblclick', e => { if (e.target === $('#canvas')) toggleFull(); });
  document.addEventListener('fullscreenchange', () => { closeTrays(); keepAwake(); });
  small.addEventListener('change', closeTrays);

  let wakeLock = null;
  /** Stops the screen from sleeping while something is playing in full screen. */
  async function keepAwake() {
    const wanted = immersed() && player.playing && !document.hidden;
    if (wanted && !wakeLock) {
      try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } catch { /* not available */ }
    } else if (!wanted && wakeLock) wakeLock.release();
  }
  document.addEventListener('visibilitychange', keepAwake);

  /* ---------- Settings menu ---------- */

  const swatch = palette => `linear-gradient(90deg, ${[0.25, 0.5, 0.75, 0.95].map(t => color.rampCss(palette.ramp, t)).join(', ')})`;
  const swatches = [['auto', 'Picture'], ...Object.entries(color.PRESETS).map(([id, p]) => [id, p.name])].map(([id, name]) => el('button', { 'data-id': id, onclick: () => { settings.colours = id; applyColours(); showSettings(); } }, name));
  $('#swatches').append(...swatches);
  function showSettings() {
    for (const b of swatches) {
      b.setAttribute('aria-pressed', b.dataset.id === settings.colours);
      b.style.setProperty('--swatch', swatch(color.PRESETS[b.dataset.id] ?? picturePalette ?? color.PRESETS.dusk));
    }
    $('#sensitivity').value = settings.sensitivity;
    fill($('#sensitivity'));
    $('#autoScene').value = settings.autoScene;
    $('#showPicture').checked = settings.showPicture;
    $('#calm').checked = settings.calm;
    $('#slideshow').value = settings.slideshow;
  }
  $('#sensitivity').addEventListener('input', e => { settings.sensitivity = Number(e.target.value); fill(e.target); });
  $('#autoScene').addEventListener('change', e => { settings.autoScene = e.target.value; sceneClock = 0; });
  $('#showPicture').addEventListener('change', e => { settings.showPicture = e.target.checked; });
  $('#calm').addEventListener('change', e => { settings.calm = e.target.checked; });
  $('#slideshow').addEventListener('change', e => { settings.slideshow = e.target.value; slideClock = 0; });

  // Menus open under the button that called them, kept inside the window.
  for (const button of document.querySelectorAll('[popovertarget]')) {
    button.addEventListener('click', () => {
      const box = button.getBoundingClientRect(), width = Math.min(330, innerWidth - 24), { style } = document.getElementById(button.getAttribute('popovertarget'));
      style.top = `${box.bottom + 6}px`;
      style.left = `${clamp(box.right - width, 12, innerWidth - width - 12)}px`;
      showSettings();
      listFolders();
    });
  }

  /* ---------- Keyboard ---------- */

  const SHORTCUTS = [
    ['Space', 'Play or pause'], ['N / P', 'Next or previous song'], ['← / →', 'Back or forward 5 seconds'], ['↑ / ↓', 'Volume'], ['M', 'Mute'], ['S', 'Shuffle'], ['R', 'Repeat'],
    ['1 – 9', 'Choose a scene'], ['V', 'Switch between visuals and picture'], ['[ / ]', 'Previous or next picture'], ['+ / − / 0', 'Zoom or fit the picture'],
    ['F', 'Full screen'], ['L / I', 'Show or hide music or pictures'], ['H', 'Show or hide both'], ['/', 'Search'], ['?', 'This list'],
  ];
  $('#shortcuts dl').append(...SHORTCUTS.map(([keys, what]) => el('div', {}, el('dt', {}, keys), el('dd', {}, what))));
  const showShortcuts = () => $('#shortcuts').showModal();
  $('#keys').addEventListener('click', showShortcuts);
  $('#shortcuts .icon-button').addEventListener('click', () => $('#shortcuts').close());
  $('#shortcuts').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  window.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || $('#shortcuts').open || (e.key === 'Escape' && document.querySelector(':popover-open'))) return;
    const inPicture = settings.view === 'picture';
    if (e.target.matches('input[type="search"], select') || (e.key === ' ' ? e.target.matches('button, [type="checkbox"]') : e.target.matches('[type="range"]') && e.key.startsWith('Arrow'))) return;
    const actions = {
      ' ': playOrPause, n: () => step(1), p: () => step(-1), s: toggleShuffle, r: cycleRepeat, m: () => $('#mute').click(),
      ArrowLeft: () => (inPicture ? stepPicture(-1) : player.seek(player.time - 5)), ArrowRight: () => (inPicture ? stepPicture(1) : player.seek(player.time + 5)),
      ArrowUp: () => setVolume(settings.volume + 0.05), ArrowDown: () => setVolume(settings.volume - 0.05),
      v: () => setView(inPicture ? 'visuals' : 'picture'), '[': () => stepPicture(-1), ']': () => stepPicture(1),
      '+': () => viewer.zoom(1.25), '=': () => viewer.zoom(1.25), '-': () => viewer.zoom(0.8), 0: () => viewer.fit(),
      Escape: closeTrays, f: toggleFull, l: () => toggleTray('music'), i: () => toggleTray('pictures'), h: togglePanels, '?': showShortcuts,
      '/': () => { if (!body.classList.contains('music-on')) toggleTray('music'); $('#search').focus(); $('#search').select(); },
    };
    const scene = SCENES[Number(e.key) - 1], action = scene ? () => pickScene(scene.id) : actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (!action || (e.repeat && !e.key.startsWith('Arrow'))) return;
    e.preventDefault();
    action();
    wake();
  });
  // Something clicked with the mouse shouldn't hold on to the keyboard, or Space and the arrows would act on it.
  let byMouse = false;
  window.addEventListener('pointerdown', () => { byMouse = true; }, true);
  window.addEventListener('keydown', e => {
    byMouse = false;
    if (e.key === 'Tab' || e.target !== body) wake();       // controls that are being used from the keyboard stay in view
  }, true);
  const letGo = selector => () => { if (byMouse && document.activeElement?.matches(selector)) document.activeElement.blur(); };
  window.addEventListener('click', letGo('button, #wave, [type="range"], [type="checkbox"]'));
  window.addEventListener('change', letGo('select, [type="range"]'));

  /* ---------- Hiding the controls when the mouse rests ---------- */

  let restAt = performance.now() + 4000, pointer = '';
  const wake = () => { restAt = performance.now() + 2800; body.classList.remove('idle'); };
  window.addEventListener('pointermove', e => { const at = `${e.clientX},${e.clientY}`; if (at !== pointer) { pointer = at; wake(); } });
  window.addEventListener('pointerdown', wake);
  const inUse = () => $('#stage .strip').matches(':hover, :focus-within:has(:focus-visible)') || (immersed() && document.querySelector('#deck:hover, .tray:hover')) || document.querySelector(':popover-open, dialog[open]') || document.activeElement === $('#search');

  /* ---------- Every frame ---------- */

  let previous = performance.now(), slideClock = 0, sceneClock = 0, quietFor = 0, skip = false, shownClock = '';

  function frame(now) {
    requestAnimationFrame(frame);
    const sound = player.listen();
    quietFor = sound ? 0 : quietFor + (now - previous) / 1000;
    if (quietFor > 5 && (skip = !skip)) return;          // nothing playing: half the frames, half the power
    const dt = clamp((now - previous) / 1000, 0.001, 0.1);          // no leaps after the window was hidden
    previous = now;

    if (sound && sound.rate !== ears.sampleRate) ears = new App.dsp.Listener(sound.rate);
    ears.sensitivity = settings.sensitivity;
    const beat = ears.update(dt, sound?.left, sound?.right, sound?.end);

    if (settings.view === 'visuals') {
      stage.pictureOn = settings.showPicture;
      stage.calm = settings.calm;
      stage.render(dt, ears, sound);
    }
    waveform.draw(dt);

    const { time, duration } = player, clock = player.current ? `${formatTime(time)}${duration ? ` / ${formatTime(duration)}` : ''}` : '';
    if (clock !== shownClock) {
      shownClock = $('#clock').textContent = clock;
      const slider = $('#wave');
      slider.setAttribute('aria-valuemax', Math.round(duration));
      slider.setAttribute('aria-valuenow', Math.round(time));
      slider.setAttribute('aria-valuetext', clock.replace('/', 'of'));
    }
    const row = $('.song.now');
    if (row) for (const part of ['low', 'mid', 'high']) row.style.setProperty(`--${part}`, ears[part].toFixed(2));

    slideClock += dt;
    if (library.pictures.length > 1 && (settings.slideshow === 'beat' ? beat && slideClock > 3.5 : slideClock > Number(settings.slideshow))) { slideClock = 0; stepPicture(1, { automatic: true }); }
    if (sound) sceneClock += dt;
    if (sceneClock > Number(settings.autoScene)) nextScene();
    if (now > restAt && (sound || immersed()) && !inUse()) body.classList.add('idle');
  }

  /* ---------- Start ---------- */

  /** The app's name, drawn as a picture so the first scene can build it out of dust. */
  function wordmark() {
    const canvas = pictures.makeCanvas(1600, 760), g = canvas.getContext('2d'), ink = g.createLinearGradient(140, 0, 1460, 0);
    [0.42, 0.55, 0.72, 0.9].forEach((t, i) => ink.addColorStop(i / 3, color.rampCss(color.PRESETS.dusk.ramp, t)));
    g.fillRect(0, 0, 1600, 760);
    g.font = '700 268px Bahnschrift, "DIN Alternate", "Segoe UI", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = ink; g.fillText('Afterimage', 800, 300, 1440);
    return Object.assign(pictures.prepare(canvas), { palette: color.PRESETS.dusk });
  }

  new ResizeObserver(([{ contentRect: { width, height } }]) => {
    if (!width || !height) return;
    stage.resize(width, height, window.devicePixelRatio);
    trimAxis();
  }).observe($('#canvas'));
  $('#noVisuals').hidden = stage.supported;
  setVolume(settings.volume, settings.muted);
  showModes();
  showSettings();
  layout();
  showScene(SCENES.find(s => s.id === settings.scene)?.id ?? 'dust');       // until one is picked, Ring takes over with the first song
  setView(settings.view);

  library.restore().then(async () => {
    $('#welcome').hidden = library.folders.length > 0;
    const { last, picture } = settings;
    const item = picture && library.pictures.find(p => p.id === picture);
    if (item && item.folder.state === 'ready') choose(item, { quiet: true });
    const track = last && library.tracks.find(t => t.id === last.id);
    if (track) player.cue(track, songs.items, last.time);
  });
  // Folders unlocked later in the visit: bring back the picture that was chosen last time.
  library.on('change', () => {
    if (chosen !== COVER || !settings.picture) return;
    const item = library.pictures.find(p => p.id === settings.picture);
    if (item?.folder.state === 'ready') choose(item, { quiet: true });
  });
  setInterval(remember, 5000);
  window.addEventListener('pagehide', () => { remember(); App.saveSettings(); });
  requestAnimationFrame(frame);

  App.debug = { library, player, stage, viewer, songs, grid, waveform, get ears() { return ears; } };
})(window.App);
