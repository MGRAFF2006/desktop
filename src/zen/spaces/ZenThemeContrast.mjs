/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Contrast rules for the text Zen draws over a space's gradient. Colours are
// [r, g, b] arrays with channels in 0-255. This module has no browser
// dependencies so that it can be unit tested with Node.

// WCAG 2.x level AA for normal-size text.
export const kMinTextContrast = 4.5;

const kBlack = [0, 0, 0];
const kWhite = [255, 255, 255];

// How many steps readableTextColor takes from the preferred tinted,
// translucent text to the opaque base colour.
const kReadabilitySteps = 10;

// WCAG relative luminance, https://www.w3.org/TR/WCAG21/#dfn-relative-luminance
export function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.04045
      ? value / 12.92
      : Math.pow((value + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(rgb1, rgb2) {
  const lum1 = relativeLuminance(rgb1);
  const lum2 = relativeLuminance(rgb2);
  return (Math.max(lum1, lum2) + 0.05) / (Math.min(lum1, lum2) + 0.05);
}

// The colour `foreground` drawn at `alpha` ends up as over `background`.
export function composite(foreground, alpha, background) {
  return foreground.map(
    (channel, i) => channel * alpha + background[i] * (1 - alpha)
  );
}

// The lowest contrast text of this colour and opacity has against any of the
// backgrounds it can be drawn on.
export function worstContrast(text, opacity, backgrounds) {
  return Math.min(
    ...backgrounds.map(background =>
      contrastRatio(composite(text, opacity, background), background)
    )
  );
}

// `base` (black or white) with a hint of `accent`.
function tinted(accent, base, tint) {
  return composite(accent, tint, base).map(Math.round);
}

/**
 * Whether light text reads better than dark text on these backgrounds.
 *
 * @param {number[]} accent - The colour both text candidates are tinted with.
 * @param {number[][]} backgrounds - Every colour the text may be drawn on.
 * @param {object} style - `tint` and `opacity` of the text. `darkTextOpacity`
 *   lowers the dark candidate's opacity to bias the choice towards light text.
 * @returns {boolean}
 */
export function prefersLightText(
  accent,
  backgrounds,
  { tint, opacity, darkTextOpacity = opacity }
) {
  const light = worstContrast(
    tinted(accent, kWhite, tint),
    opacity,
    backgrounds
  );
  const dark = worstContrast(
    tinted(accent, kBlack, tint),
    darkTextOpacity,
    backgrounds
  );
  return light > dark;
}

/**
 * The text colour for a set of backgrounds. It starts as `tint` of the accent
 * mixed into black (or white for `light`) at `opacity`. Where that falls below
 * `minContrast` against any background, it steps towards the opaque base
 * colour, which is the most contrast text of that lightness can have.
 *
 * @param {number[]} accent - The space's accent colour.
 * @param {number[][]} backgrounds - Every colour the text may be drawn on.
 * @param {object} style - `light`, `tint`, `opacity` and `minContrast`.
 * @returns {{rgb: number[], opacity: number, contrast: number}} The colour,
 *   its opacity and the worst contrast it reaches.
 */
export function readableTextColor(
  accent,
  backgrounds,
  { light, tint, opacity, minContrast = kMinTextContrast }
) {
  const base = light ? kWhite : kBlack;
  let result;
  for (let step = 0; step <= kReadabilitySteps; step++) {
    const progress = step / kReadabilitySteps;
    const rgb = tinted(accent, base, tint * (1 - progress));
    const alpha =
      Math.round((opacity + (1 - opacity) * progress) * 1000) / 1000;
    result = {
      rgb,
      opacity: alpha,
      contrast: worstContrast(rgb, alpha, backgrounds),
    };
    if (result.contrast >= minContrast) {
      break;
    }
  }
  return result;
}

/**
 * Whether to use light text. Keeps `preferLight` unless only the other scheme
 * reaches `minContrast`. A saturated mid-tone such as pure red can reach AA
 * with just one of the two, and the preference, which compares tinted
 * translucent text, may pick the other. When neither scheme can reach it, as
 * on a gradient from a very dark to a very light colour, switching would only
 * move the unreadable part, so the preference stays.
 *
 * @param {number[]} accent - The space's accent colour.
 * @param {number[][]} backgrounds - Every colour the text may be drawn on.
 * @param {object} style - `preferLight` plus the readableTextColor style.
 * @returns {boolean}
 */
export function readableScheme(
  accent,
  backgrounds,
  { preferLight, minContrast = kMinTextContrast, ...style }
) {
  const preferred = readableTextColor(accent, backgrounds, {
    ...style,
    minContrast,
    light: preferLight,
  });
  if (preferred.contrast >= minContrast) {
    return preferLight;
  }
  const other = readableTextColor(accent, backgrounds, {
    ...style,
    minContrast,
    light: !preferLight,
  });
  return other.contrast >= minContrast ? !preferLight : preferLight;
}
