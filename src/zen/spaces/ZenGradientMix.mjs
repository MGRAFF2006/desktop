/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// How a space gradient mixes its colours. Colours are [r, g, b] arrays with
// channels in 0-255. This module has no browser dependencies so that it can
// be unit tested with Node.

export const kGradientStops = 12;
const kGradientChroma = 0;
const kGradientHueEase = 0;
export const kBaseGradientStart = 0;
export const kBaseGradientEnd = 0.75;

function toLinear(c) {
  const a = Math.abs(c);
  return (
    Math.sign(c) * (a <= 0.04045 ? a / 12.92 : ((a + 0.055) / 1.055) ** 2.4)
  );
}

function toGamma(c) {
  const a = Math.abs(c);
  return (
    Math.sign(c) * (a <= 0.0031308 ? a * 12.92 : 1.055 * a ** (1 / 2.4) - 0.055)
  );
}

export function srgbToLinear(channel) {
  return toLinear(channel / 255);
}

export function linearToSrgb(c) {
  return Math.min(255, Math.max(0, toGamma(c) * 255));
}

export function rgbToOklab(color) {
  const r = color[0];
  const g = color[1];
  const b = color[2];
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = Math.cbrt(
    0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb
  );
  const m = Math.cbrt(
    0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb
  );
  const s = Math.cbrt(
    0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb
  );
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToRgb(color) {
  const labL = color[0];
  const labA = color[1];
  const labB = color[2];
  const l = (labL + 0.3963377774 * labA + 0.2158037573 * labB) ** 3;
  const m = (labL - 0.1055613458 * labA - 0.0638541728 * labB) ** 3;
  const s = (labL - 0.0894841775 * labA - 1.291485548 * labB) ** 3;
  const lr = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return [linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb)];
}

// The base layer's colour at `t` from the primary to the second colour, in
// Oklab. `via` is the third colour, whose hue the mix passes through.
export function mixBase(rgb1, rgb2, t, via = null) {
  const lab1 = rgbToOklab(rgb1);
  const lab2 = rgbToOklab(rgb2);
  const plain = lab1.map((v, i) => v + (lab2[i] - v) * t);
  const [c1, c2] = [Math.hypot(lab1[1], lab1[2]), Math.hypot(lab2[1], lab2[2])];
  const [h1, h2] = [Math.atan2(lab1[2], lab1[1]), Math.atan2(lab2[2], lab2[1])];
  const wrap = angle => {
    while (angle > Math.PI) {
      angle -= 2 * Math.PI;
    }
    while (angle < -Math.PI) {
      angle += 2 * Math.PI;
    }
    return angle;
  };
  let dh = wrap(h2 - h1);
  const labVia = via && rgbToOklab(via);
  if (labVia && Math.hypot(labVia[1], labVia[2]) > 1e-4) {
    const toVia = wrap(Math.atan2(labVia[2], labVia[1]) - h1);
    const onShortArc =
      dh >= 0 ? toVia >= 0 && toVia <= dh : toVia <= 0 && toVia >= dh;
    if (!onShortArc) {
      dh -= Math.sign(dh || 1) * 2 * Math.PI;
    }
  }
  // Ease the hue so the gradient lingers near both end hues and crosses the
  // ones in between more quickly, keeping them a tint rather than a band.
  const smooth = t * t * (3 - 2 * t);
  const eased = t + (smooth - t) * kGradientHueEase;
  // A colour with no chroma has no hue of its own, so follow the other one.
  const hue = c1 < 1e-4 ? h2 : c2 < 1e-4 ? h1 : h1 + dh * eased;
  const chroma = c1 + (c2 - c1) * t;
  const vivid = [plain[0], chroma * Math.cos(hue), chroma * Math.sin(hue)];
  return oklabToRgb(plain.map((v, i) => v + (vivid[i] - v) * kGradientChroma));
}

/**
 * The colours of the base layer at each of its stops, before painting. The
 * base layer runs from the primary to the second colour.
 *
 * @param {number[][]} rgbs - The theme colours, primary first.
 * @returns {{position: number, rgb: number[]}[]}
 */
export function baseGradientColors(rgbs) {
  const colors = [];
  for (let i = 0; i < kGradientStops; i++) {
    const position = i / (kGradientStops - 1);
    const t = Math.min(
      1,
      Math.max(
        0,
        (position - kBaseGradientStart) /
          (kBaseGradientEnd - kBaseGradientStart)
      )
    );
    colors.push({ position, rgb: mixBase(rgbs[0], rgbs[1], t, rgbs[2]) });
  }
  return colors;
}

/**
 * Colours between consecutive stops of a CSS linear-gradient, which mixes
 * opaque colours channel by channel in sRGB.
 *
 * @param {number[][]} stops - The painted stop colours, in order.
 * @param {number} [count] - Samples per pair of stops, ends excluded.
 * @returns {number[][]}
 */
export function srgbGradientSamples(stops, count = kGradientStops - 2) {
  const samples = [];
  for (let i = 1; i < stops.length; i++) {
    for (let k = 1; k <= count; k++) {
      const t = k / (count + 1);
      samples.push(stops[i - 1].map((v, c) => v + (stops[i][c] - v) * t));
    }
  }
  return samples;
}
