/* The nine scenes. Each is one or two small GLSL programs and a function that draws them.
   All of them can see the same things: the spectrum now, its recent past, the song's energy,
   the current colours, and the current picture (your image or the album cover). */
(App => {
  'use strict';

  const HISTORY = 1024;                    // rows of remembered spectrum, 60 per second

  const SHARED = `
#define PI 3.14159265
uniform vec2 uRes;                         // size of the drawing in pixels
uniform float uTime, uDt, uNow;            // seconds, seconds since last frame, newest history row
uniform float uFlow;                       // a clock that runs faster when the song has more energy
uniform float uLow, uMid, uHigh, uVolume;  // 0..1 energy
uniform float uPunch, uBeat;               // sharp bass hits, detected beats (both fade out quickly)
uniform float uPicOn, uPicMix;             // whether to show the picture, and the fade to the next one
uniform vec2 uPicAspect;
uniform sampler2D uSpec, uPast, uRamp, uPicA, uPicB, uSoftA, uSoftB;

float luma(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
mat2 turn(float a) { float s = sin(a), c = cos(a); return mat2(c, s, -s, c); }
vec3 ramp(float t) { return textureLod(uRamp, vec2(mix(.002, .998, clamp(t, 0., 1.)), .5), 0.).rgb; }
vec4 spec(float x) { return textureLod(uSpec, vec2(x, .5), 0.); }                                   // level, peak, left, right
vec2 past(float x, float age) { return textureLod(uPast, vec2(x, (uNow - age + .5) / ${HISTORY}.), 0.).rg; }  // left, right

vec2 fit(vec2 p, float box, float pic) {   // crop to fill, and flip because pictures are stored top row first
  p = (p - .5) * (box > pic ? vec2(1., pic / box) : vec2(box / pic, 1.)) + .5;
  return vec2(p.x, 1. - p.y);
}
vec3 picture(vec2 p, float box) {
  return mix(texture(uPicA, fit(p, box, uPicAspect.x)).rgb, texture(uPicB, fit(p, box, uPicAspect.y)).rgb, uPicMix);
}
vec3 blurred(vec2 p, float box) {
  return mix(texture(uSoftA, fit(p, box, uPicAspect.x)).rgb, texture(uSoftB, fit(p, box, uPicAspect.y)).rgb, uPicMix);
}

float hash(vec2 p) {
  uvec2 q = uvec2(ivec2(p)) * uvec2(1597334673u, 3812015801u);
  return float((q.x ^ q.y) * 1597334673u) / 4294967295.;
}
vec3 noise(vec2 p) {                       // value, and its slope in x and y
  vec2 i = floor(p), f = p - i;
  vec2 u = f * f * f * (f * (f * 6. - 15.) + 10.), du = 30. * f * f * (f * (f - 2.) + 1.);
  float a = hash(i), b = hash(i + vec2(1, 0)), c = hash(i + vec2(0, 1)), d = hash(i + vec2(1, 1));
  float x = b - a, y = c - a, xy = a - b - c + d;
  return vec3(a + x * u.x + y * u.y + xy * u.x * u.y, du * (vec2(x, y) + xy * u.yx));
}
vec2 swirl(vec2 p) { vec3 n = noise(p); return vec2(n.z, -n.y); }   // a flow that never bunches up
`;

  const IN = 'in vec2 uv; out vec4 o;\n';

  /* ---------- Shaders ---------- */

  const BARS = IN + `
uniform float uBars;
float box(vec2 p, vec2 size, float r) { vec2 q = abs(p) - size + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
void main() {
  vec2 p = gl_FragCoord.xy;
  float left = uRes.x * .05, width = uRes.x * .9, ground = floor(uRes.y * .22), height = uRes.y * .62;
  float stepY = max(5., floor(height / 46.)), steps = floor(height / stepY), pitch = width / uBars;
  float below = step(p.y, ground), y = mix(p.y - ground, (ground - p.y) * 1.5, below);
  float i = floor((p.x - left) / pitch), j = floor(y / stepY);
  vec4 s = max(max(spec((i + .2) / uBars), spec((i + .5) / uBars)), spec((i + .8) / uBars));
  float inside = step(0., i) * step(i, uBars - .5) * step(j, steps);
  float lit = clamp(s.r * steps - j, 0., 1.), cap = step(1., s.g * steps) * step(abs(j - floor(s.g * steps)), .5);
  vec2 cell = vec2(fract((p.x - left) / pitch) - .5, fract(y / stepY) - .5) * vec2(pitch, stepY);
  float shape = clamp(.5 - box(cell, vec2(pitch * .38, stepY * .34), min(2.5, stepY * .25)), 0., 1.) * inside;
  vec3 tone = ramp(.42 + .5 * j / steps);
  vec3 art = picture(vec2(uv.x, (ground + y) / uRes.y), uRes.x / uRes.y);
  art = art * 1.3 + tone * .3 * (1. - smoothstep(0., .5, luma(art)));
  vec3 light = mix(tone, art, uPicOn * .85);
  vec3 c = light * lit * (1. + .35 * uPunch) + ramp(.78) * cap * (1. - lit) * .6 + light * .022;
  c *= shape * mix(1., .34 * exp(-y / (height * .12)), below);
  o = vec4(c, 0.);
}`;

  const RING = IN + `
void main() {
  float unit = min(uRes.x, uRes.y), px = 1. / unit;
  vec2 p = (gl_FragCoord.xy - .5 * uRes) / unit;
  float r = length(p), a = atan(abs(p.x), -p.y) / PI;            // 0 at the bottom (bass) to 1 at the top (treble)
  float side = smoothstep(-.02, .02, p.x);                       // left channel on the left, right on the right
  float disc = .19 * (1. + .07 * uPunch);

  const float RAYS = 88.;
  float centre = (floor(a * RAYS) + .5) / RAYS;
  vec4 s = spec(centre * .9 + .012);
  float v = mix(s.b, s.a, side);
  float from = disc + .013, len = .002 + .2 * v;
  float d = length(vec2((a - centre) * PI * r, max(max(from - r, r - from - len), 0.))) - from * PI / RAYS * .29;
  float ray = clamp(.5 - d / px, 0., 1.);

  // Everything just heard keeps travelling outwards, cut into fine grooves like a record.
  float out_ = max(r - from, 0.);
  vec2 e2 = past(a * .9 + .012, out_ * 190.);
  float e = mix(e2.r, e2.g, side);
  float groove = .5 + .5 * sin(r * unit * 6.2832 / max(4., unit / 190.));
  vec3 c = ramp(.12 + .72 * e) * pow(e, 1.7) * exp(-out_ * 2.4) * (.25 + .75 * groove) * .85 * step(from, r);

  c = mix(c, ramp(.46 + .5 * v) * (1. + .5 * v), ray);
  float label = clamp((disc - r) / px + .5, 0., 1.);
  vec3 art = mix(ramp(.25 + .5 * r / disc), picture(p / (2. * disc) * (1. - .05 * uPunch) + .5, 1.), uPicOn);
  c = mix(c, art, label);
  c += ramp(.9) * exp(-pow((r - disc - .003) / .0028, 2.)) * (.12 + .9 * uPunch);
  o = vec4(c, max(label, ray));
}`;

  // A glowing beam drawn the way a cathode-ray tube does it: a soft dot swept along each segment,
  // so slow strokes burn bright and fast ones stay thin.
  const BEAM_VERTEX = `
uniform sampler2D uTrace;
uniform float uWidth, uShape, uSide;
out vec3 vSegment; out float vGain;
const float COUNT = 1024.;
vec2 point(int i) {
  vec4 s = texelFetch(uTrace, ivec2(i, 0), 0);
  float x = float(i) / (COUNT - 1.);
  if (uShape < .5) return uRes * vec2(mix(.03, .97, x), .5 + .37 * (uSide < .5 ? s.x : s.y));
  vec3 q = s.xyz * pow(max(length(s.xyz), 1e-3), -.5);                  // open up the quiet inner loops
  q.xz *= turn(uTime * .22);
  q.yz *= turn(.6 + .4 * sin(uTime * .13));
  return uRes * .5 + q.xy * uRes.y * .37 / (1. + .25 * q.z);
}
void main() {
  vec2 a = point(gl_InstanceID), b = point(gl_InstanceID + 1), d = b - a;
  float len = length(d);
  vec2 along = len > 1e-3 ? d / len : vec2(1, 0), across = vec2(-along.y, along.x);
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  float reach = uWidth * 3.2;
  vec2 p = (corner.x < 0. ? a : b) + (along * corner.x + across * corner.y) * reach;
  vSegment = vec3(corner.x < 0. ? -reach : len + reach, corner.y * reach, len);
  float x = float(gl_InstanceID) / COUNT;
  vGain = uShape < .5 ? smoothstep(0., .05, x) * smoothstep(1., .95, x) : sin(x * PI);
  gl_Position = vec4(p / uRes * 2. - 1., 0., 1.);
}`;
  const BEAM = `
in vec3 vSegment; in float vGain; out vec4 o;
uniform float uWidth, uGain, uShape;
float erf(float x) { float a = abs(x), t = 1. + (.278393 + (.230389 + .078108 * a * a) * a) * a; t *= t; return sign(x) * (1. - 1. / (t * t)); }
void main() {
  float s = uWidth * 1.41421, len = max(vSegment.z, .02);
  float along = .5 * (erf(vSegment.x / s) - erf((vSegment.x - len) / s)) / len;
  float across = exp(-vSegment.y * vSegment.y / (s * s));
  float usual = uRes.x / 1024.;
  o = vec4(along * across * usual * mix(1., len / usual, mix(.42, .93, uShape)) * uGain * vGain);
}`;
  // What the beam drew fades away, drifting slightly outwards.
  const BEAM_FADE = IN + `
uniform sampler2D uPrevious;
uniform float uKeep, uGrow;
void main() { o = vec4(max(texture(uPrevious, (uv - .5) * uGrow + .5).r * uKeep - .0004, 0.)); }`;
  // Brightness picks the colour, so a dying trace slides down the palette: an afterimage.
  const BEAM_VIEW = IN + `
uniform sampler2D uTraceLight;
void main() {
  float e = texture(uTraceLight, uv).r, x = 1. - exp(-e * 1.5);
  o = vec4(ramp(.2 + .66 * x) * (1. - exp(-e * 2.6)) * 1.2 + ramp(1.) * smoothstep(1.2, 7., e) * .5, 0.);
}`;

  const RIDGE_VERTEX = `
uniform float uRows;
out vec3 vEdge; out vec4 vInfo;
const float STEP = 4., COLS = 220.;
float height(float x, float born) {        // bass in the middle, left channel to the left
  float side = abs(x), at = mix(.075, .84, pow(side, .9));
  vec2 s = vec2(0.);
  for (int i = -3; i <= 3; i++) s += textureLod(uPast, vec2(at + float(i) * .0052, (born + .5) / ${HISTORY}.), 0.).rg * (4. - abs(float(i))) / 16.;
  float h = mix(s.r, s.g, smoothstep(-.09, .09, x));
  return (pow(h, 1.15) * mix(1.15, .8, side) + .02 * hash(vec2(floor(x * 110. + 200.), born))) * smoothstep(1., .55, side);
}
void main() {
  float row = uRows - 1. - float(gl_InstanceID);                 // far rows first, near rows paint over them
  float beat = uNow / STEP, newest = floor(beat), age = beat - newest + row, born = mod((newest - row) * STEP, ${HISTORY}.);
  float x = floor(float(gl_VertexID) * .5) / COLS * 2. - 1.;
  float far = age / uRows, z = 1. + 2.1 * far, zNext = 1. + 2.1 * max(age - 1.3, -.4) / uRows;
  float aspect = uRes.x / uRes.y, amp = 1.05 * smoothstep(0., 1., age);
  vec2 half_ = .5 * uRes;
  float ground = .46 - 1.3 / z, nextGround = .46 - 1.3 / zNext, tall = amp / z;
  float dx = 2. / COLS, h = height(x, born);
  float slope = (height(x + dx, born) - height(x - dx, born)) * tall * half_.y / (2. * dx * 1.12 * half_.x / z);
  float lean = 1. / sqrt(1. + min(slope * slope, 60.));
  float thick = mix(1.25, .7, far) * max(1., uRes.y / 900.);
  float crest = (ground + h * tall) * half_.y, margin = (thick + 1.5) / lean, foot = (age < 2.5 ? -1.02 : min(nextGround, ground - .01)) * half_.y;
  bool top = (gl_VertexID & 1) == 1;
  vEdge = vec3(top ? -margin : crest - foot, lean, thick);
  vInfo = vec4(h, far, x * .5 + .5, smoothstep(0., 1., age) * smoothstep(1., .8, far));
  gl_Position = vec4(x * 1.12 / z, (top ? crest + margin : foot) / half_.y, 0., 1.);
}`;
  const RIDGE = `
in vec3 vEdge; in vec4 vInfo; out vec4 o;
void main() {
  float line = clamp(vEdge.z + .5 - abs(vEdge.x) * vEdge.y, 0., 1.), body = clamp(vEdge.x + .5, 0., 1.);
  vec3 art = picture(vec2(vInfo.z, .12 + .8 * vInfo.y), 1.6);
  vec3 tone = ramp(.34 + .66 * vInfo.x);
  vec3 c = mix(tone, art * 1.3 + tone * .45, uPicOn * .7) * (.4 + 1.5 * vInfo.x) * mix(1., .45, vInfo.y);
  vec3 ground = ramp(.03) * .55 + (tone * .05 + art * .05 * uPicOn) * vInfo.x * exp(-vEdge.x * 9. / uRes.y);
  o = vec4(mix(ground * body, c, line), max(line, body)) * vInfo.w;
}`;

  const KALEIDO = IN + `
void main() {
  vec2 p = (gl_FragCoord.xy * 2. - uRes) / uRes.y;
  float r = length(p);
  // Bass from a moment ago is still travelling outwards, bending the glass as it passes.
  vec2 w = past(.05, r * 40.); float wave = max(w.r, w.g);
  float a = atan(p.y, p.x) + uFlow * .03, wedge = PI / 3.;
  a = abs(mod(a, wedge) - .5 * wedge);
  vec2 q = vec2(cos(a), sin(a)) * r * (1. - .08 * uPunch) * (1. - .10 * wave);

  // Fold space over a few tilted mirrors. Every fold doubles the pattern.
  float size = 1.;
  for (int i = 0; i < 4; i++) {
    q = abs(q) - vec2(.52 + .08 * sin(uFlow * .05), .30 + .07 * cos(uFlow * .043)) * (1. + .05 * uMid);
    q *= turn(.62 + uFlow * .021 + float(i) * .4);
    q *= 1.22; size *= 1.22;
  }
  vec2 at = q * .30 + .5;
  vec3 plain = ramp(.4 + .3 * sin(q.x * 3. + 2. * sin(q.y * 2.4 + uFlow * .1)));
  vec3 c = mix(plain, picture(at, uPicAspect.x), uPicOn);

  // Each facet catches the light at its own angle, and brighter when its pitch is playing.
  float facet = .5 + .5 * sin(dot(q, vec2(2.3, 1.7)) + uFlow * .16), heard = spec(fract(.12 + .33 * facet + .22 * r)).r;
  c = pow(c, vec3(1.12)) * (.62 + .55 * facet + .5 * wave + .9 * heard * heard);
  c += ramp(.88) * exp(-min(abs(q.x), abs(q.y)) / size * 190.) * (.05 + .5 * uHigh * heard);
  c *= mix(1., .45, smoothstep(.6, 2.1, r));
  o = vec4(c, 1.);
}`;

  const MELT = IN + `
uniform sampler2D uPrevious;
uniform float uFresh;
vec3 crisp(vec2 at) {                      // Catmull-Rom sampling: repeated blending stays sharp instead of turning to fog
  vec2 p = at * uRes, c = floor(p - .5) + .5, f = p - c;
  vec2 w0 = f * (-.5 + f * (1. - .5 * f)), w1 = 1. + f * f * (-2.5 + 1.5 * f), w2 = f * (.5 + f * (2. - 1.5 * f)), w3 = f * f * (-.5 + .5 * f);
  vec2 wm = w1 + w2, m = (c + w2 / wm) / uRes, l = (c - 1.) / uRes, h = (c + 2.) / uRes;
  vec4 s = vec4(texture(uPrevious, vec2(m.x, l.y)).rgb, 1.) * wm.x * w0.y + vec4(texture(uPrevious, vec2(l.x, m.y)).rgb, 1.) * w0.x * wm.y
         + vec4(texture(uPrevious, m).rgb, 1.) * wm.x * wm.y + vec4(texture(uPrevious, vec2(h.x, m.y)).rgb, 1.) * w3.x * wm.y
         + vec4(texture(uPrevious, vec2(m.x, h.y)).rgb, 1.) * wm.x * w3.y;
  return max(s.rgb / s.a, 0.);
}
void main() {
  float aspect = uRes.x / uRes.y, t = uFlow * .06;
  vec2 k = vec2(aspect, 1.), p = (uv - .5) * k;
  vec2 v = swirl(p * 1.5 + vec2(t, -t * .7)) + .55 * swirl(p * 3.7 - vec2(t * 1.3, t)) + .25 * swirl(p * 9. + t);
  vec2 move = v * (.0005 + .0034 * uLow + .0014 * uMid) - p * (.0004 + .008 * uPunch);
  vec3 before = crisp(uv + move * uDt * 60. / k);
  vec3 fresh = mix(ramp(.4 + .32 * sin(p.x * 4. + 9. * noise(p * 2.5 + t).x)), picture(uv, aspect), uPicOn);
  float bring = 1. - exp(-uDt * mix(3., .95, smoothstep(.05, .5, uVolume)));
  o = vec4(mix(before, fresh, max(bring, uFresh)), 1.);
}`;
  // Lights the flowing colours from above as if they were thick wet paint.
  const MELT_VIEW = IN + `
uniform sampler2D uPaint;
void main() {
  vec2 px = 1.5 / uRes;
  vec3 c = texture(uPaint, uv).rgb;
  float l = luma(texture(uPaint, uv - vec2(px.x, 0.)).rgb), r = luma(texture(uPaint, uv + vec2(px.x, 0.)).rgb);
  float d = luma(texture(uPaint, uv - vec2(0., px.y)).rgb), t = luma(texture(uPaint, uv + vec2(0., px.y)).rgb);
  vec3 n = normalize(vec3(sqrt(l) - sqrt(r), sqrt(d) - sqrt(t), .16));
  float shine = pow(max(dot(n, normalize(vec3(-.35, .6, .72))), 0.), 18.), shade = dot(n, normalize(vec3(-.3, .7, 1.)));
  c *= mix(1., .55 + .55 * shade, .6);
  c += mix(vec3(1.), c * 2., .5) * shine * (.05 + .12 * uHigh);
  o = vec4(c, 1.);
}`;

  const DUST_VERTEX = `
uniform vec2 uGrid;
uniform float uDot;
out vec4 vColor;
void main() {
  vec2 cell = vec2(gl_VertexID % int(uGrid.x), gl_VertexID / int(uGrid.x)), jitter = vec2(hash(cell), hash(cell + 71.)) - .5;
  vec2 st = (cell + .5 + jitter * .28) / uGrid;
  float box = uGrid.x / uGrid.y, seed = hash(cell + 13.);
  float lod = log2(float(textureSize(uPicA, 0).x) / uGrid.x) + .3;
  vec3 a = textureLod(uPicA, fit(vec2(st.x, 1. - st.y), box, uPicAspect.x), lod).rgb, b = textureLod(uPicB, fit(vec2(st.x, 1. - st.y), box, uPicAspect.y), lod).rgb;
  vec3 c = mix(ramp(.25 + .6 * noise(st * 5.).x), mix(a, b, uPicMix), uPicOn);
  float light = sqrt(luma(c));
  vec3 p = vec3((st.x - .5) * box, .5 - st.y, 0.);

  // Dark specks listen to the bass and bright ones to the treble, and each rises with its own pitch.
  float heard = spec(mix(.03, .9, clamp(light + (seed - .5) * .1, 0., 1.))).r;
  p.z += light * .16 + heard * heard * .62 * (.55 + .45 * seed);
  vec2 drift = swirl(p.xy * 2.1 + uFlow * .09) + .5 * swirl(p.xy * 5.3 - uFlow * .12);
  p.xy += drift * (.003 + .030 * uLow * uVolume);
  p += vec3(normalize(p.xy + 1e-4) * .55, 1.) * uPunch * .085 * pow(seed, 5.);
  float idle = 1. - smoothstep(0., .25, uVolume);
  p.z += idle * .05 * sin(p.x * 5. + uTime * .8) * sin(p.y * 4. - uTime * .6);

  p.xz *= turn(.5 * sin(uTime * .16));
  p.yz *= turn(-.38 + .16 * sin(uTime * .11));
  float screen = uRes.x / uRes.y, size = min(1.62, screen * 1.62 / box), away = 2.3 - p.z;
  vec2 at = p.xy * size * 2.3 / away;
  gl_Position = vec4(at.x / screen, at.y, 0., 1.);
  gl_PointSize = max(1., uDot * size * 2.3 / away * (.75 + .5 * light));
  vColor = vec4(c * (.85 + 1.5 * heard) + ramp(.75) * heard * heard * .35, .4 + .6 * light);
}`;
  const DUST = `
in vec4 vColor; out vec4 o;
void main() {
  vec2 p = gl_PointCoord * 2. - 1.;
  float a = clamp((1. - dot(p, p)) * 1.8, 0., 1.);
  o = vec4(vColor.rgb * a, a);
}`;

  const SPECTROGRAM = IN + `
void main() {
  const float LIVE = .075, SECONDS = 11.;
  float edge = 1. - LIVE, px = 1. / uRes.x;
  vec4 s = spec(uv.y);
  if (uv.x < edge) {
    vec2 lr = past(uv.y, (1. - uv.x / edge) * SECONDS * 60.);
    float v = max(lr.r, lr.g);
    o = vec4(ramp(v * 1.05) * smoothstep(-.12, .35, v), 1.);
  } else {
    float x = (uv.x - edge) / LIVE, on = clamp((s.r - x) * LIVE * uRes.x + .5, 0., 1.);
    o = vec4(mix(ramp(0.) * .5, ramp(.3 + .7 * s.r), on), 1.);
    o.rgb += ramp(.9) * exp(-pow((s.g - x) * LIVE * uRes.x / 1.2, 2.)) * step(.01, s.g) * .7;
  }
  o.rgb += ramp(.85) * exp(-abs(uv.x - edge) / px * .8) * .25;
}`;

  /* ---------- Drawing ---------- */

  const beamScene = shape => (s, u) => {
    const [now, before] = s.pair('beam');
    const uWidth = Math.max(1, s.height / 950) * (shape ? 1.05 : 1.2);
    s.draw('beamFade', now, u, { uPrevious: before.texture, uKeep: Math.exp(-u.uDt / (shape ? 0.15 : 0.06)), uGrow: 1 - 0.18 * u.uDt * (0.4 + u.uLow) });
    const perFrame = Math.min(1.6, u.uDt * 60);   // same brightness whatever the refresh rate
    const beam = { uTrace: s.trace.texture, uWidth, uShape: shape, uGain: perFrame * (shape ? 0.2 : 0.5) };
    for (const uSide of shape ? [0] : [0, 1]) s.draw('beam', now, u, { ...beam, uSide }, { blend: 'add', mode: 'strip', vertices: 4, instances: 1023 });
    s.draw('beamView', s.scene, u, { uTraceLight: now.texture });
  };

  // glow: how much light bleeds around bright areas. backdrop: what sits behind (sharp picture, soft picture, nothing).
  // ambient and lit: how visible that backdrop is in the dark, and how strongly the scene's own light reveals it.
  const SCENES = [
    {
      id: 'bars', name: 'Bars', glow: 0.55, backdrop: 'soft', ambient: 0.035, lit: 0.9, axis: 'x',
      draw: (s, u) => s.draw('bars', s.scene, u, { uBars: App.clamp(Math.round(s.width / s.scale / 23), 18, 96) }),
    },
    { id: 'ring', name: 'Ring', glow: 0.5, backdrop: 'soft', ambient: 0.05, lit: 0.8, draw: (s, u) => s.draw('ring', s.scene, u) },
    { id: 'scope', name: 'Scope', glow: 0.7, backdrop: 'sharp', ambient: 0.03, lit: 3.4, trace: 'wave', draw: beamScene(0) },
    { id: 'orbit', name: 'Orbit', glow: 0.7, backdrop: 'sharp', ambient: 0.03, lit: 3.4, trace: 'orbit', draw: beamScene(1) },
    {
      id: 'ridges', name: 'Ridges', glow: 0.5, backdrop: 'soft', ambient: 0.05, lit: 0.8,
      draw: (s, u) => s.draw('ridge', s.scene, u, { uRows: 58 }, { clear: true, blend: 'over', mode: 'strip', vertices: 442, instances: 58 }),
    },
    { id: 'kaleido', name: 'Kaleido', glow: 0.16, draw: (s, u) => s.draw('kaleido', s.scene, u) },
    {
      id: 'melt', name: 'Melt', glow: 0.12,
      draw: (s, u) => {
        const [now, before, isNew] = s.pair('paint');
        s.draw('melt', now, u, { uPrevious: before.texture, uFresh: isNew ? 1 : 0 });
        s.draw('meltView', s.scene, u, { uPaint: now.texture });
      },
    },
    {
      id: 'dust', name: 'Dust', glow: 0.3, backdrop: 'soft', ambient: 0.03, lit: 0.25,
      draw: (s, u) => {
        const box = App.clamp(App.lerp(u.uPicAspect[0], u.uPicAspect[1], u.uPicMix), 0.6, 2.4);
        const rows = Math.round(Math.sqrt((s.width * s.height > 1.2e6 ? 150000 : 90000) / box)), cols = Math.round(rows * box);
        s.draw('dust', s.scene, u, { uGrid: [cols, rows], uDot: (0.5 * s.height / rows) * 1.12 }, { clear: true, blend: 'over', mode: 'points', vertices: cols * rows });
      },
    },
    { id: 'spectrogram', name: 'Spectrogram', glow: 0.08, axis: 'y', draw: (s, u) => s.draw('spectrogram', s.scene, u) },
  ];

  const PROGRAMS = {
    bars: [BARS], ring: [RING], beam: [BEAM, BEAM_VERTEX], beamFade: [BEAM_FADE], beamView: [BEAM_VIEW], ridge: [RIDGE, RIDGE_VERTEX],
    kaleido: [KALEIDO], melt: [MELT], meltView: [MELT_VIEW], dust: [DUST, DUST_VERTEX], spectrogram: [SPECTROGRAM],
  };

  App.scenes = { SCENES, PROGRAMS, SHARED, HISTORY };
})(window.App);
