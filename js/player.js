/* Playing songs: the play order, the transport, and the tap that lets the visuals listen in. */
(App => {
  'use strict';
  const { Emitter, clamp, settings, Locked } = App;

  const TAP = 32768;                              // samples of recent sound kept for the visuals

  class Player extends Emitter {
    current = null;                               // the song in the deck, loaded or not
    playing = false;                              // what was asked for: stays true while one song hands over to the next
    #library; #el = new Audio(); #url = null; #ready = false; #resumeAt = 0; #ticket = 0;
    #list = []; #order = []; #at = -1; #failures = 0;
    #context = null;

    constructor(library) {
      super();
      this.#library = library;
      const el = this.#el;
      el.preload = 'auto';
      el.addEventListener('play', () => this.#set(true));
      el.addEventListener('pause', () => { if (!el.ended) this.#set(false); });
      el.addEventListener('durationchange', () => { if (this.current && Number.isFinite(el.duration)) this.current.duration = el.duration; });
      el.addEventListener('ended', () => { if (this.#ready) this.#ended(); });       // not if the next song is already being opened
      el.addEventListener('playing', () => { this.#failures = 0; });
      el.addEventListener('error', () => {
        if (!this.#ready) return;
        if (el.paused) this.#ready = false;       // only being cued up: say so if and when play is pressed
        else this.#failed(`This browser can't play “${this.current?.title}”.`);
      });

      const session = navigator.mediaSession;     // media keys and the Windows volume overlay
      if (session) {
        const actions = { play: () => this.play(), pause: () => this.pause(), nexttrack: () => this.next(), previoustrack: () => this.previous(), seekto: d => this.seek(d.seekTime), seekbackward: () => this.seek(this.time - 10), seekforward: () => this.seek(this.time + 10) };
        for (const [name, fn] of Object.entries(actions)) try { session.setActionHandler(name, fn); } catch { /* not offered here */ }
      }
    }

    #set(playing) {
      if (this.playing === playing) return;
      this.playing = playing;
      this.emit('state');
    }

    /** True while the chosen song is still being fetched from the disk. */
    get opening() { return this.playing && !this.#ready; }
    get time() { return this.#ready ? this.#el.currentTime : this.#resumeAt; }
    get duration() { return (this.#ready && Number.isFinite(this.#el.duration) ? this.#el.duration : this.current?.duration) ?? 0; }

    /* ---------- Sound ---------- */

    /** Browsers only allow sound after a click, so the audio graph is built on the first play. */
    #connect() {
      if (this.#context) return;
      const context = (this.#context = new AudioContext());
      const source = context.createMediaElementSource(this.#el);
      const stereo = new GainNode(context, { channelCount: 2, channelCountMode: 'explicit' });    // spreads mono files over both sides
      const split = context.createChannelSplitter(2);
      this.volumeNode = context.createGain();
      source.connect(stereo).connect(this.volumeNode).connect(context.destination);
      stereo.connect(split);                      // tapped before the volume control, so quiet listening still gives big visuals
      this.taps = [0, 1].map(channel => { const a = new AnalyserNode(context, { fftSize: TAP }); split.connect(a, channel); return { node: a, samples: new Float32Array(TAP) }; });
      this.applyVolume();
    }

    get sampleRate() { return this.#context?.sampleRate ?? 48000; }

    /** The last moments of sound, ending at what is leaving the speakers right now. Null while paused. */
    listen() {
      if (this.#el.paused || !this.#context) return null;
      for (const { node, samples } of this.taps) node.getFloatTimeDomainData(samples);
      const { outputLatency = 0, sampleRate } = this.#context;
      // Bluetooth headphones can lag by a fifth of a second. Look back by as much, less the time drawing takes.
      const behind = clamp(Math.round((outputLatency - 0.06) * sampleRate), 0, TAP / 2);
      return { left: this.taps[0].samples, right: this.taps[1].samples, end: TAP - behind, rate: sampleRate };
    }

    applyVolume() {
      const level = settings.muted ? 0 : settings.volume ** 2;       // squared, so the slider feels even
      this.volumeNode?.gain.setTargetAtTime(level, this.#context.currentTime, 0.015);
    }

    /* ---------- Transport ---------- */

    async play() {
      if (!this.current) return;
      if (!this.#ready) return this.#load(this.#resumeAt, true);
      this.#connect();
      if (this.#context.state !== 'running') this.#context.resume();
      try {
        await this.#el.play();
      } catch (error) {
        if (error.name !== 'NotAllowedError') return;       // replaced by another song, or reported by the error event
        this.#set(false);
        this.emit('problem', 'The browser blocked playback. Press play again.');
      }
    }

    pause() { this.#set(false); this.#el.pause(); }
    toggle() { return this.playing ? this.pause() : this.play(); }

    seek(seconds) {
      const to = clamp(seconds, 0, this.duration ? Math.max(0, this.duration - 0.05) : Infinity);       // some recordings don't say how long they are
      if (this.#ready) this.#el.currentTime = to; else this.#resumeAt = to;
    }

    /** Starts `list` at `index`. What follows comes from the same list. */
    playFrom(list, index) {
      this.#list = [...list];
      this.#shuffleFrom(index);
      this.#failures = 0;
      return this.#open(this.#list[index], true);
    }

    /** Plays these songs right away. After them, the list goes on where it was. */
    playNow(tracks) {
      if (!this.#order.length) return this.playFrom(tracks, 0);
      const first = this.#order[this.#at] + 1;
      this.#list.splice(first, 0, ...tracks);
      this.#order = this.#order.map(i => (i < first ? i : i + tracks.length));
      this.#order.splice(++this.#at, 0, ...tracks.map((_, i) => first + i));
      this.#failures = 0;
      return this.#open(tracks[0], true);
    }

    /** Puts a song in the deck without playing it, as after a restart. */
    cue(track, list, time = 0) {
      this.#list = [...list];
      this.#shuffleFrom(this.#list.indexOf(track));
      return this.#open(track, false, time);
    }

    #shuffleFrom(index) {
      const rest = this.#list.map((_, i) => i);
      if (settings.shuffle) {
        rest.splice(index, 1);
        for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
        this.#order = [index, ...rest];
        this.#at = 0;
      } else {
        this.#order = rest;
        this.#at = index;
      }
    }

    setShuffle(on) {
      settings.shuffle = on;
      if (this.#at >= 0) this.#shuffleFrom(this.#order[this.#at]);
    }

    /** Forgets songs whose folder was removed, without disturbing the one that is playing. */
    prune(exists) {
      const now = this.#order[this.#at], moved = new Map(), kept = [];
      this.#list.forEach((track, i) => { if (i === now || exists(track)) { moved.set(i, kept.length); kept.push(track); } });
      if (kept.length === this.#list.length) return;
      this.#list = kept;
      this.#order = this.#order.filter(i => moved.has(i)).map(i => moved.get(i));
      this.#at = this.#order.indexOf(moved.get(now));
    }

    next() { return this.#step(1, true); }
    previous() { return this.time > 3 ? this.seek(0) : this.#step(-1, true); }

    #step(by, asked) {
      if (!this.#order.length) return;
      let to = this.#at + by;
      if (to >= this.#order.length) {
        if (settings.repeat === 'off' && !asked) { this.pause(); return this.seek(0); }
        if (settings.shuffle) { const last = this.#order[this.#at]; this.#shuffleFrom(last); to = Math.min(1, this.#order.length - 1); } else to = 0;
      }
      if (to < 0) to = settings.repeat === 'off' ? 0 : this.#order.length - 1;
      this.#at = to;
      return this.#open(this.#list[this.#order[to]], true);
    }

    #ended() {
      if (settings.repeat === 'one') { this.#el.currentTime = 0; return this.play(); }
      this.#step(1, false);
    }

    #failed(message) {
      this.#ready = false;
      this.emit('problem', message);
      if (++this.#failures < 5 && this.#order.length > 1) this.#step(1, false);    // skip it, but don't race through a broken folder
      else this.pause();                          // the song before it may still be sounding
    }

    /* ---------- Loading ---------- */

    #open(track, play, time = 0) {
      this.#ready = false;
      this.#resumeAt = time;
      this.current = track;
      this.emit('track', track);
      return play ? this.#load(time, true) : this.preload();
    }

    /** Gets a cued song ready, so its cover and waveform show, unless its folder still needs permission. */
    preload() {
      const idle = this.current && !this.#ready && !this.playing;       // a song that is being opened to play mustn't be interrupted
      if (idle && this.current.folder.state === 'ready') return this.#load(this.#resumeAt, false);
    }

    async #load(time, play) {
      const ticket = ++this.#ticket, track = this.current;
      if (play) { this.#connect(); this.#set(true); }       // while the click still counts
      let file;
      try {
        file = await this.#library.file(track);
      } catch (error) {
        if (ticket !== this.#ticket || !play) return;
        if (error instanceof Locked) { this.pause(); return this.emit('problem', `“${error.message}” needs your permission before it can be played.`); }
        return this.#failed(`“${track.title}” can't be found. It may have been moved or deleted.`);
      }
      if (ticket !== this.#ticket) return;        // another song was chosen in the meantime
      if (this.#url) URL.revokeObjectURL(this.#url);
      this.#el.src = this.#url = URL.createObjectURL(file);
      this.#ready = true;
      if (time) this.#el.currentTime = time;
      this.emit('file', { track, file });
      if (play && this.playing) return this.play();         // unless pause was pressed in the meantime
    }
  }

  App.Player = Player;
})(window.App);
