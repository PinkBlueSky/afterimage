/* A thin layer over WebGL 2: programs with named uniforms, float render targets and textures. */
(App => {
  'use strict';

  const HEADER = '#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n';
  const FULLSCREEN = `out vec2 uv;
void main() {
  uv = vec2(gl_VertexID << 1 & 2, gl_VertexID & 2);
  gl_Position = vec4(uv * 2. - 1., 0., 1.);
}`;

  class Program {
    #gl; #handle; #shaders; #uniforms = null; #name;

    /** Compilation starts now but is only waited for on first use, so the driver can work in the background. */
    constructor(gl, name, fragment, vertex = FULLSCREEN, shared = '') {
      this.#gl = gl;
      this.#name = name;
      this.#handle = gl.createProgram();
      this.#shaders = [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].map(([type, source]) => {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, HEADER + shared + source);
        gl.compileShader(shader);
        gl.attachShader(this.#handle, shader);
        return shader;
      });
      gl.linkProgram(this.#handle);
    }

    #finish() {
      const gl = this.#gl, p = this.#handle;
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
        const logs = [...this.#shaders.map(s => gl.getShaderInfoLog(s)), gl.getProgramInfoLog(p)].filter(Boolean);
        throw new Error(`Shader "${this.#name}" failed: ${logs.join('\n')}`);
      }
      this.#uniforms = new Map();
      let unit = 0;
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const { name, type } = gl.getActiveUniform(p, i);
        this.#uniforms.set(name, { type, at: gl.getUniformLocation(p, name), unit: type === gl.SAMPLER_2D ? unit++ : -1 });
      }
    }

    /** Makes this the active program and sets every uniform it knows about from the given objects. */
    use(...sets) {
      const gl = this.#gl;
      if (!this.#uniforms) this.#finish();
      gl.useProgram(this.#handle);
      for (const set of sets) {
        for (const name in set) {
          const u = this.#uniforms.get(name);
          if (!u) continue;
          const v = set[name];
          if (u.type === gl.FLOAT) gl.uniform1f(u.at, v);
          else if (u.type === gl.FLOAT_VEC2) gl.uniform2f(u.at, v[0], v[1]);
          else if (u.type === gl.INT) gl.uniform1i(u.at, v);
          else if (u.type === gl.SAMPLER_2D) {
            gl.activeTexture(gl.TEXTURE0 + u.unit);
            gl.bindTexture(gl.TEXTURE_2D, v);
            gl.uniform1i(u.at, u.unit);
          }
        }
      }
    }
  }

  /** A floating-point texture that can be drawn into. */
  class Target {
    constructor(gl, format = gl.RGBA16F) {
      this.gl = gl;
      this.format = format;
      this.texture = gl.createTexture();
      this.frame = gl.createFramebuffer();
      this.width = this.height = 0;
    }

    resize(width, height) {
      if (width === this.width && height === this.height) return false;
      const gl = this.gl;
      this.width = width;
      this.height = height;
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      const half = this.format === gl.RGBA16F;
      gl.texImage2D(gl.TEXTURE_2D, 0, this.format, width, height, 0, gl.RGBA, half ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return true;
    }
  }

  /** A texture of plain numbers (spectrum, history, colour ramp) that JavaScript rewrites. */
  class DataTexture {
    constructor(gl, width, height, channels, { filter = gl.LINEAR, wrapT = gl.CLAMP_TO_EDGE } = {}) {
      this.gl = gl;
      this.width = width;
      this.layout = { 2: gl.RG, 4: gl.RGBA }[channels];
      this.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, { 2: gl.RG16F, 4: gl.RGBA16F }[channels], width, height);
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, wrapT]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    }

    write(data, row = 0, rows = 1) {
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, this.width, rows, this.layout, gl.FLOAT, data);
    }
  }

  /** Uploads a canvas as a photo texture: stored as sRGB so blending happens in linear light. */
  function uploadPicture(gl, texture, source) {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT], [gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    const sharp = gl.getExtension('EXT_texture_filter_anisotropic');
    if (sharp) gl.texParameteri(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  }

  App.gl = { Program, Target, DataTexture, uploadPicture };
})(window.App);
