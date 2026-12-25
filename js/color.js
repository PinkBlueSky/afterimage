/* Colour: OKLab conversion, reading a palette out of a picture, and building the
   dark-to-light ramp that both the visuals and the interface are coloured with. */
(App => {
  'use strict';
  const { clamp, lerp } = App;

  const TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
    const c = i / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const toSrgb = x => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

  function linearToLab(r, g, b) {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
  }

  function labToLinear(L, a, b) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ];
  }

  const RAD = Math.PI / 180;
  const polar = (L, C, h) => [L, C * Math.cos(h * RAD), C * Math.sin(h * RAD)];
  const chromaOf = (a, b) => Math.hypot(a, b);
  const hueOf = (a, b) => (Math.atan2(b, a) / RAD + 360) % 360;
  const hueGap = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  const inGamut = rgb => rgb.every(v => v >= -0.0005 && v <= 1.0005);

  /** The most chroma, up to `C`, that an sRGB screen can show at this lightness and hue. */
  function fitChroma(L, C, h) {
    if (inGamut(labToLinear(...polar(L, C, h)))) return C;
    let lo = 0, hi = C;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(labToLinear(...polar(L, mid, h)))) lo = mid; else hi = mid;
    }
    return lo;
  }

  const css = (L, C, h) => `oklch(${L.toFixed(3)} ${C.toFixed(3)} ${h.toFixed(1)})`;

  /** 256 linear-light RGBA entries, blended in OKLab so the middle never goes muddy. */
  function buildRamp(stops) {
    const lab = stops.map(([L, C, h]) => polar(L, fitChroma(L, C, h), h));
    const out = new Float32Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * (lab.length - 1), k = Math.min(lab.length - 2, Math.floor(x)), t = x - k;
      const rgb = labToLinear(...lab[k].map((v, c) => lerp(v, lab[k + 1][c], t)));
      for (let c = 0; c < 3; c++) out[i * 4 + c] = clamp(rgb[c]);
      out[i * 4 + 3] = 1;
    }
    return out;
  }

  /** `stops` are five [lightness, chroma, hue] steps from shadow to highlight. */
  function makePalette(name, stops, accentStop = stops[2]) {
    const [, accentC, accentH] = accentStop;
    const C = fitChroma(0.78, Math.min(accentC, 0.165), accentH);
    return {
      name, stops, ramp: buildRamp(stops),
      hue: stops[0][2], tint: clamp(stops[0][1] / 0.04),
      accent: { L: 0.78, C, h: accentH },
    };
  }

  const PRESETS = {
    dusk: makePalette('Dusk', [[0.10, 0.040, 278], [0.36, 0.140, 272], [0.63, 0.190, 28], [0.81, 0.130, 62], [0.95, 0.050, 95]]),
    ember: makePalette('Ember', [[0.10, 0.030, 18], [0.34, 0.125, 20], [0.61, 0.200, 35], [0.81, 0.160, 72], [0.96, 0.070, 100]]),
    lagoon: makePalette('Lagoon', [[0.10, 0.030, 245], [0.38, 0.100, 238], [0.63, 0.115, 205], [0.83, 0.120, 172], [0.96, 0.050, 140]]),
    orchid: makePalette('Orchid', [[0.10, 0.040, 305], [0.36, 0.150, 300], [0.62, 0.205, 350], [0.80, 0.125, 25], [0.95, 0.040, 70]]),
    moss: makePalette('Moss', [[0.10, 0.022, 160], [0.36, 0.075, 155], [0.62, 0.135, 138], [0.84, 0.165, 118], [0.96, 0.070, 105]]),
    silver: makePalette('Silver', [[0.10, 0.006, 260], [0.36, 0.010, 260], [0.62, 0.010, 250], [0.82, 0.006, 90], [0.97, 0.004, 90]]),
  };

  /** Groups RGBA pixels into a few representative colours (k-means in OKLab, seeded so results repeat). */
  function clusters(px, k = 7) {
    const pts = [];
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] >= 128) pts.push(linearToLab(TO_LINEAR[px[i]], TO_LINEAR[px[i + 1]], TO_LINEAR[px[i + 2]]));
    }
    if (!pts.length) return [];
    const dist = (p, q) => (p[0] - q[0]) ** 2 * 0.6 + (p[1] - q[1]) ** 2 * 2 + (p[2] - q[2]) ** 2 * 2;

    const mean = [0, 1, 2].map(c => pts.reduce((sum, p) => sum + p[c], 0) / pts.length);
    const centres = [mean], nearest = pts.map(p => dist(p, mean));
    while (centres.length < k) {
      let far = 0;
      for (let i = 1; i < pts.length; i++) if (nearest[i] > nearest[far]) far = i;
      if (nearest[far] < 1e-4) break;
      const c = [...pts[far]];
      centres.push(c);
      pts.forEach((p, i) => { nearest[i] = Math.min(nearest[i], dist(p, c)); });
    }

    let groups = [];
    for (let round = 0; round < 8; round++) {
      groups = centres.map(() => ({ n: 0, L: 0, a: 0, b: 0 }));
      for (const p of pts) {
        let best = 0, bestD = Infinity;
        for (let c = 0; c < centres.length; c++) {
          const d = dist(p, centres[c]);
          if (d < bestD) { bestD = d; best = c; }
        }
        const g = groups[best];
        g.n++; g.L += p[0]; g.a += p[1]; g.b += p[2];
      }
      groups.forEach((g, i) => { if (g.n) centres[i] = [g.L / g.n, g.a / g.n, g.b / g.n]; });
    }
    return groups.filter(g => g.n).map(g => {
      const L = g.L / g.n, a = g.a / g.n, b = g.b / g.n;
      return { share: g.n / pts.length, L, C: chromaOf(a, b), h: hueOf(a, b) };
    });
  }

  /**
   * Turns a picture into a palette. The picture's darker colour leads the shadows and its lighter
   * colour leads the highlights, so the visuals keep the same mood as the image.
   */
  function paletteFromPixels(px) {
    const found = clusters(px);
    if (!found.length) return PRESETS.dusk;
    const score = c => c.C * Math.sqrt(c.share) * (1 - Math.min(1, Math.abs(c.L - 0.62) / 0.62) * 0.7);
    const byScore = [...found].sort((a, b) => score(b) - score(a));
    const main = byScore[0];

    if (main.C < 0.028) {                       // black-and-white picture: stay monochrome
      const h = main.h, C = main.C;
      return makePalette('Picture', [[0.10, C * 0.4, h], [0.36, C, h], [0.62, C, h], [0.82, C * 0.7, h], [0.97, C * 0.3, h]]);
    }

    // Use the picture's own shadow and highlight colours. If it has none that differ, do what painters do:
    // lean the shadows towards blue and the highlights towards yellow.
    const lean = (h, towards) => { const gap = ((towards - h + 540) % 360) - 180; return (h + clamp(gap, -26, 26) + 360) % 360; };
    const pick = wanted => byScore.find(c => c !== main && c.C > 0.035 && wanted(c) && hueGap(c.h, main.h) > 14 && score(c) > score(main) * 0.08);
    const dark = pick(c => c.L < main.L - 0.06) ?? { C: main.C, h: lean(main.h, 280) };
    const light = pick(c => c.L > main.L + 0.04) ?? { C: main.C, h: lean(main.h, 95) };
    const vivid = C => clamp(C * 1.15, 0.07, 0.2);
    const base = found.filter(c => c.L < 0.45 && c.C > 0.012).sort((a, b) => b.share - a.share)[0] ?? dark;

    return makePalette('Picture', [
      [0.10, clamp(base.C, 0.012, 0.04), base.h],
      [0.36, vivid(dark.C) * 0.85, dark.h],
      [0.62, vivid(main.C), main.h],
      [0.81, vivid(light.C) * 0.85, light.h],
      [0.96, vivid(light.C) * 0.3, lean(light.h, 95)],
    ]);
  }

  /** sRGB CSS colour at position t (0..1) of a palette's ramp. */
  function rampCss(ramp, t) {
    const i = Math.round(clamp(t) * 255) * 4;
    return `rgb(${[0, 1, 2].map(c => Math.round(clamp(toSrgb(ramp[i + c])) * 255)).join(' ')})`;
  }

  App.color = { linearToLab, labToLinear, fitChroma, hueOf, hueGap, chromaOf, css, polar, buildRamp, makePalette, paletteFromPixels, clusters, rampCss, TO_LINEAR, toSrgb, PRESETS };
})(window.App);
