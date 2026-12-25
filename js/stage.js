/* Runs the visuals: feeds sound, colours and pictures to the current scene, then adds glow,
   the lit backdrop and the fade between scenes. */
(App => {
  'use strict';
  const { clamp, lerp } = App;
  const { Program, Target, DataTexture, uploadPicture } = App.gl;
  const { SCENES, PROGRAMS, SHARED, HISTORY } = App.scenes;
  const { BANDS, trigger } = App.dsp;

  const GLOW_LEVELS = 6, TRACE = 1024;
  const IN = 'in vec2 uv; out vec4 o;\n';

  const SHRINK = IN + `
uniform sampler2D uFrom; uniform vec2 uTexel;
vec3 at(float x, float y) { return texture(uFrom, uv + vec2(x, y) * uTexel).rgb; }
void main() {
  vec3 near = at(-1., -1.) + at(1., -1.) + at(-1., 1.) + at(1., 1.);
  vec3 edge = at(-2., 0.) + at(2., 0.) + at(0., -2.) + at(0., 2.), corner = at(-2., -2.) + at(2., -2.) + at(-2., 2.) + at(2., 2.);
  o = vec4(near * .125 + at(0., 0.) * .125 + edge * .0625 + corner * .03125, 1.);
}`;
  const GROW = IN + `
uniform sampler2D uFrom, uOwn; uniform vec2 uTexel; uniform float uSpread;
vec3 at(float x, float y) { return texture(uFrom, uv + vec2(x, y) * uTexel).rgb; }
void main() {
  vec3 c = at(0., 0.) * 4. + (at(-1., 0.) + at(1., 0.) + at(0., -1.) + at(0., 1.)) * 2. + at(-1., -1.) + at(1., -1.) + at(-1., 1.) + at(1., 1.);
  o = vec4(mix(texture(uOwn, uv).rgb, c / 16., uSpread), 1.);
}`;
  const FINISH = IN + `
uniform sampler2D uScene, uGlow, uWide, uGhost;
uniform float uGlowAmount, uBackdrop, uSoft, uAmbient, uLit, uGhostAmount;
void main() {
  float aspect = uRes.x / uRes.y;
  vec4 s = texture(uScene, uv);
  vec3 c = s.rgb + texture(uGlow, uv).rgb * uGlowAmount;
  vec3 back = mix(picture(uv, aspect), blurred(uv, aspect), uSoft);
  c += back * (uAmbient * (1. + .5 * uLow) + texture(uWide, uv).rgb * uLit) * uBackdrop * uPicOn * (1. - min(s.a, 1.));
  vec2 q = uv - .5;
  c *= 1. - .55 * dot(q, q);
  c = mix(c, .72 + .28 * (1. - exp(-(c - .72) / .28)), step(.72, c));          // roll highlights off gently
  c = mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1. / 2.4)) - .055, step(.0031308, c));
  c = mix(c, texture(uGhost, uv).rgb, uGhostAmount);
  c += (hash(gl_FragCoord.xy + fract(uTime) * 511.) - .5) / 255.;              // hides banding in dark gradients
  o = vec4(c, 1.);
}`;
  const COPY = IN + 'uniform sampler2D uFrom;\nvoid main() { o = texture(uFrom, uv); }';

  class Stage {
    constructor(canvas) {
      this.canvas = canvas;
      this.scene_ = SCENES[0];
      this.scale = 1;                      // drawing pixels per CSS pixel
      this.quality = 1;                    // lowered automatically if the computer cannot keep up
      this.width = this.height = 0;
      this.pictures = [];                  // newest last: { sharp, soft }
      this.pictureOn = true;
      this.calm = false;
      this.fade = 1;
      this.ghost = 0;
      this.time = 0;
      this.rows = 1;
      this.written = 0;
      this.frameTime = 1 / 60;
      this.slowFor = this.slowest = 0;
      this.settled = false;                // true once lowering the quality has had its chance
      this.traceData = new Float32Array(TRACE * 4);
      this.traceGain = 1;
      this.historyRow = new Float32Array(BANDS * 2);

      canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.gl = null; });
      canvas.addEventListener('webglcontextrestored', () => this.#start());
      this.#start();
    }

    get supported() { return Boolean(this.gl); }
    get sceneId() { return this.scene_.id; }

    #start() {
      const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' });
      if (!gl || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) return;
      this.gl = gl;
      gl.bindVertexArray(gl.createVertexArray());

      this.programs = {};
      for (const [name, [fragment, vertex]] of Object.entries(PROGRAMS)) this.programs[name] = new Program(gl, name, fragment, vertex, SHARED);
      this.programs.shrink = new Program(gl, 'shrink', SHRINK);
      this.programs.grow = new Program(gl, 'grow', GROW);
      this.programs.finish = new Program(gl, 'finish', FINISH, undefined, SHARED);
      this.programs.copy = new Program(gl, 'copy', COPY);

      this.scene = new Target(gl);
      this.shrunk = Array.from({ length: GLOW_LEVELS }, () => new Target(gl));
      this.grown = Array.from({ length: GLOW_LEVELS - 1 }, () => new Target(gl));
      this.final = new Target(gl, gl.RGBA8);
      this.last = new Target(gl, gl.RGBA8);
      this.pairs = {};

      this.spectrum = new DataTexture(gl, BANDS, 1, 4);
      this.past = new DataTexture(gl, BANDS, HISTORY, 2, { wrapT: gl.REPEAT });
      this.past.write(new Float32Array(BANDS * HISTORY * 2), 0, HISTORY);
      this.trace = new DataTexture(gl, TRACE, 1, 4, { filter: gl.NEAREST });
      this.ramp = new DataTexture(gl, 256, 1, 4);
      this.slots = [0, 1].map(() => ({ sharp: gl.createTexture(), soft: gl.createTexture(), aspect: 1 }));

      this.width = this.height = 0;
      if (this.palette) this.#writeRamp(this.palette.ramp);
      const kept = this.pictures.at(-1);
      this.pictures = [];
      const blank = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
      this.#fill(0, kept ?? { sharp: blank, soft: blank });
      this.#fill(1, kept ?? { sharp: blank, soft: blank });
      if (kept) this.pictures = [kept];
      if (this.cssWidth) this.resize(this.cssWidth, this.cssHeight, window.devicePixelRatio);
    }

    /* ---------- What to show ---------- */

    setScene(id) {
      const next = SCENES.find(s => s.id === id);
      if (!next || next === this.scene_) return;
      this.scene_ = next;
      if (this.gl && this.final.width) { [this.final, this.last] = [this.last, this.final]; this.ghost = 1; }
      for (const pair of Object.values(this.pairs ?? {})) pair.isNew = true;
    }

    /** `sharp` and `soft` are canvases: the picture itself and a tiny blurred copy for backdrops. */
    setPicture(picture) {
      if (this.pictures.at(-1) === picture) return;
      this.pictures = [...this.pictures.slice(-1), picture];
      if (!this.gl) return;
      if (this.fade < 1) this.slots.reverse();         // a fade was still running: finish it first
      this.#fill(1, picture);
      this.fade = 0;
    }

    #fill(slot, { sharp, soft }) {
      const s = this.slots[slot];
      uploadPicture(this.gl, s.sharp, sharp);
      uploadPicture(this.gl, s.soft, soft);
      s.aspect = sharp.width / sharp.height;
    }

    setPalette(palette) {
      this.rampFrom = this.rampNow ? this.rampNow.slice() : palette.ramp;
      this.palette = palette;
      this.rampFade = 0;
    }

    #writeRamp(values) {
      this.rampNow = values;
      this.ramp.write(values);
    }

    resize(cssWidth, cssHeight, ratio) {
      this.cssWidth = cssWidth;
      this.cssHeight = cssHeight;
      this.scale = Math.min(ratio, 2) * this.quality;
      const limit = Math.min(1, Math.sqrt(9e6 / (cssWidth * cssHeight * this.scale ** 2 || 1)));   // never more than about 4K
      this.scale *= limit;
      this.width = Math.max(2, Math.round(cssWidth * this.scale));
      this.height = Math.max(2, Math.round(cssHeight * this.scale));
    }

    #fitTargets() {
      const { width, height } = this;
      if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
      this.scene.resize(width, height);
      this.final.resize(width, height);
      this.shrunk.forEach((t, i) => t.resize(Math.max(1, width >> (i + 1)), Math.max(1, height >> (i + 1))));
      this.grown.forEach((t, i) => t.resize(this.shrunk[i].width, this.shrunk[i].height));
      if (this.last.width !== width || this.last.height !== height) this.ghost = 0;
    }

    /** Two full-size buffers for scenes that build on their own previous frame: [draw here, read this, first frame?]. */
    pair(name) {
      const gl = this.gl;
      const pair = (this.pairs[name] ??= { targets: [new Target(gl), new Target(gl)], isNew: true });
      for (const t of pair.targets) if (t.resize(this.width, this.height)) pair.isNew = true;
      pair.targets.reverse();
      const isNew = pair.isNew;
      if (isNew) {
        for (const t of pair.targets) { gl.bindFramebuffer(gl.FRAMEBUFFER, t.frame); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
        pair.isNew = false;
      }
      return [...pair.targets, isNew];
    }

    draw(name, target, shared, own = {}, { clear = false, blend = null, mode = 'full', vertices = 3, instances = 1 } = {}) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.frame : null);
      gl.viewport(0, 0, target ? target.width : this.width, target ? target.height : this.height);
      if (clear) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
      this.programs[name].use(shared, own);
      if (blend) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, blend === 'add' ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA); }
      gl.drawArraysInstanced(mode === 'points' ? gl.POINTS : mode === 'strip' ? gl.TRIANGLE_STRIP : gl.TRIANGLES, 0, vertices, instances);
      if (blend) gl.disable(gl.BLEND);
    }

    /* ---------- Every frame ---------- */

    /** `sound` is { left, right, end, rate } with the raw samples, or null when nothing plays. */
    render(dt, ears, sound) {
      if (!this.gl || this.gl.isContextLost() || !this.width) return;
      if (sound) this.#keepUp(dt);                     // while quiet, frames are left out on purpose
      dt = Math.min(dt, 0.1);
      this.time += dt;
      this.#fitTargets();
      this.#remember(dt, ears);
      this.spectrum.write(ears.packed);
      if (this.scene_.trace) this.#writeTrace(dt, sound);
      if (this.palette && this.rampFade < 1) {
        this.rampFade = Math.min(1, this.rampFade + dt / 0.9);
        const t = this.rampFade * this.rampFade * (3 - 2 * this.rampFade);
        this.#writeRamp(this.palette.ramp.map((v, i) => lerp(this.rampFrom[i], v, t)));
      }
      if (this.fade < 1) {
        this.fade = Math.min(1, this.fade + dt / 0.9);
        if (this.fade === 1) { this.slots.reverse(); }
      }

      const [a, b] = this.slots, still = this.calm ? 0.25 : 1, moving = this.fade < 1;
      const u = {
        uRes: [this.width, this.height], uTime: this.time, uDt: dt, uNow: (this.rows - 1) % HISTORY, uFlow: ears.flow * (this.calm ? 0.45 : 1),
        uLow: ears.low, uMid: ears.mid, uHigh: ears.high, uVolume: ears.volume, uPunch: ears.punch * still, uBeat: ears.beat * still,
        uPicOn: this.pictureOn ? 1 : 0, uPicMix: moving ? this.fade * this.fade * (3 - 2 * this.fade) : 0, uPicAspect: [a.aspect, moving ? b.aspect : a.aspect],
        uSpec: this.spectrum.texture, uPast: this.past.texture, uRamp: this.ramp.texture,
        uPicA: a.sharp, uPicB: moving ? b.sharp : a.sharp, uSoftA: a.soft, uSoftB: moving ? b.soft : a.soft,
      };
      this.scene_.draw(this, u);
      this.#finish(dt, u);
    }

    #finish(dt, u) {
      const { shrunk, grown, scene_: look } = this;
      const texel = t => [1 / t.width, 1 / t.height];
      shrunk.forEach((t, i) => { const from = i ? shrunk[i - 1] : this.scene; this.draw('shrink', t, { uFrom: from.texture, uTexel: texel(from) }); });
      for (let i = GLOW_LEVELS - 2; i >= 0; i--) {
        const from = i === GLOW_LEVELS - 2 ? shrunk[i + 1] : grown[i + 1];
        this.draw('grow', grown[i], { uFrom: from.texture, uOwn: shrunk[i].texture, uTexel: texel(from), uSpread: 0.62 });
      }
      this.ghost = this.ghost > 0 ? Math.max(0, this.ghost - dt / 0.7) : 0;
      this.draw('finish', this.final, u, {
        uScene: this.scene.texture, uGlow: grown[0].texture, uWide: grown[3].texture, uGhost: this.last.texture,
        uGlowAmount: look.glow, uBackdrop: look.backdrop ? 1 : 0, uSoft: look.backdrop === 'soft' ? 1 : 0,
        uAmbient: look.ambient ?? 0, uLit: look.lit ?? 0, uGhostAmount: this.ghost ** 1.6,
      });
      this.draw('copy', null, { uFrom: this.final.texture });
    }

    /** Files the current spectrum into the scrolling history at a steady 60 rows a second. */
    #remember(dt, ears) {
      this.rows += dt * 60;
      if (this.written > Math.floor(this.rows)) return;
      const [, left, right] = ears.levels, row = this.historyRow;
      for (let b = 0; b < BANDS; b++) { row[b * 2] = left[b]; row[b * 2 + 1] = right[b]; }
      while (this.written <= Math.floor(this.rows)) this.past.write(row, this.written++ % HISTORY);
    }

    #writeTrace(dt, sound) {
      const out = this.traceData;
      if (!sound) out.fill(0);
      else if (this.scene_.trace === 'wave') {
        const { left, right, end } = sound, span = TRACE * 2, from = trigger(left, right, end - span - 1800, 1700);
        let peak = 0;
        for (let i = 0; i < TRACE; i++) {
          const k = from + i * 2;
          out[i * 4] = (left[k] + left[k + 1]) / 2;
          out[i * 4 + 1] = (right[k] + right[k + 1]) / 2;
          peak = Math.max(peak, Math.abs(out[i * 4]), Math.abs(out[i * 4 + 1]));
        }
        this.#scaleTrace(dt, peak);
      } else {
        // Plot the sound against itself a moment earlier, and again a moment before that.
        // A steady note closes into a loop; harmonies tie it in knots.
        const { left, right, end, rate } = sound, step = Math.max(1, Math.round(rate / 14000)), lag = Math.round(rate * 0.0034 / step);
        const need = TRACE + lag * 2, line = (this.line ??= new Float32Array(TRACE + 400)), k = 1 - Math.exp(-2 * Math.PI * 520 / rate);
        let a = 0, b = 0, peak = 0;
        for (let i = -1500, n = need * step; i < n; i++) {
          const s = end - n + i;
          a += (left[s] + right[s] - a) * k;
          b += (a - b) * k;
          if (i >= 0 && i % step === 0) line[i / step] = b;
        }
        for (let i = 0; i < TRACE; i++) {
          for (let c = 0; c < 3; c++) { const v = line[i + lag * c]; out[i * 4 + c] = v; if (Math.abs(v) > peak) peak = Math.abs(v); }
        }
        this.#scaleTrace(dt, peak);
      }
      this.trace.write(out);
    }

    #scaleTrace(dt, peak) {
      const want = 1 / Math.max(peak, 0.04);
      this.traceGain = want < this.traceGain ? want : this.traceGain + (want - this.traceGain) * App.approach(dt, 0.8);   // never clips
      for (let i = 0; i < this.traceData.length; i++) this.traceData[i] *= this.traceGain;
    }

    /** If frames keep taking too long, draw fewer pixels. If even that doesn't help, the drawing isn't what is slow. */
    #keepUp(dt) {
      this.frameTime = lerp(this.frameTime, dt, 0.05);
      this.slowFor = this.frameTime > 1 / 40 ? this.slowFor + dt : 0;
      if (this.slowFor < 2 || this.settled) return;
      this.slowFor = 0;
      if (this.quality === 1) this.slowest = this.frameTime;
      if (this.quality > 0.45) this.quality *= 0.75;
      else {
        this.settled = true;
        if (this.frameTime > this.slowest * 0.9) this.quality = 1;      // a battery saver or the screen itself sets the pace
      }
      this.resize(this.cssWidth, this.cssHeight, window.devicePixelRatio);
    }
  }

  App.Stage = Stage;
})(window.App);
