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

// Secondary text (the space name, the New Tab button, tab sublabels) is the
// primary text drawn at this share of its opacity, as far as contrast allows.
const kSecondaryTextScale = 0.7;

// Secondary text is dimmed down to its limit, where compositing to 8-bit
// colour can cost about 0.01 of contrast, so it keeps this much in hand.
const kSecondaryTextMargin = 0.05;

/**
 * The opacity for secondary text. It is the primary text colour, dimmed to
 * `scale` of the primary opacity where that still reaches `minContrast`, and
 * only as much stronger as needed elsewhere, with a small margin for
 * rendering. Where the primary text is itself at the limit, secondary text
 * matches it.
 *
 * @param {number[]} text - The primary text colour.
 * @param {number} opacity - The primary text opacity.
 * @param {number[][]} backgrounds - Every colour the text may be drawn on.
 * @param {object} [style] - `scale` and `minContrast`.
 * @returns {number}
 */
export function secondaryTextOpacity(
  text,
  opacity,
  backgrounds,
  {
    scale = kSecondaryTextScale,
    minContrast = kMinTextContrast + kSecondaryTextMargin,
  } = {}
) {
  const full = Math.round(opacity * 1000);
  const dimmest = Math.round(full * scale);
  const worst = worstContrastOn(backgrounds);
  const passes = permille => worst(text, permille / 1000) >= minContrast;
  if (!movesAwayFromAll(text, backgrounds)) {
    // Contrast need not grow with opacity here, so take the first that passes.
    for (let permille = dimmest; permille < full; permille++) {
      if (passes(permille)) {
        return permille / 1000;
      }
    }
    return opacity;
  }
  // Contrast grows with opacity: search for the lowest opacity that passes.
  if (dimmest >= full || !passes(full - 1)) {
    return opacity;
  }
  if (passes(dimmest)) {
    return dimmest / 1000;
  }
  let fails = dimmest;
  let pass = full - 1;
  while (pass - fails > 1) {
    const middle = Math.floor((fails + pass) / 2);
    if (passes(middle)) {
      pass = middle;
    } else {
      fails = middle;
    }
  }
  return pass / 1000;
}

// worstContrast for many text colours against the same backgrounds, with the
// backgrounds' luminance worked out once.
function worstContrastOn(backgrounds) {
  const luminances = backgrounds.map(relativeLuminance);
  return (text, opacity) => {
    let worst = Infinity;
    backgrounds.forEach((background, i) => {
      const lum1 = relativeLuminance(composite(text, opacity, background));
      const lum2 = luminances[i];
      const ratio =
        (Math.max(lum1, lum2) + 0.05) / (Math.min(lum1, lum2) + 0.05);
      worst = Math.min(worst, ratio);
    });
    return worst;
  };
}

// Whether `text` is lighter, or darker, than each background in every
// channel. Then raising its opacity moves every channel, and so the
// luminance, steadily away from the background, and contrast only grows.
function movesAwayFromAll(text, backgrounds) {
  return backgrounds.every(
    background =>
      text.every((channel, i) => channel >= background[i]) ||
      text.every((channel, i) => channel <= background[i])
  );
}

// The selected tab's default surface, as zen-workspaces.css draws it with
// --tab-background-color-selected: translucent white mixed with the space's
// primary colour. Keep these in sync with that rule.
export const kSelectionOverlay = {
  lightText: { alpha: 0.18, share: 0.95 },
  darkText: { alpha: 0.8, share: 0.98 },
};

// WCAG 2.x non-text contrast, sought between a shaded selected tab and the
// gradient around it, but never with more than kMaxSelectionShade of black.
const kMinSelectionContrast = 3;
const kMaxSelectionShade = 0.5;

/**
 * The default selected-tab overlay, i.e. what `color-mix(in srgb, white at
 * alpha share%, primary)` resolves to.
 *
 * @param {number[]} primary - The space's primary colour.
 * @param {boolean} lightText - Whether the text on it is light.
 * @returns {{rgb: number[], alpha: number}}
 */
export function defaultSelectionOverlay(primary, lightText) {
  const { alpha, share } = lightText
    ? kSelectionOverlay.lightText
    : kSelectionOverlay.darkText;
  const mixedAlpha = alpha * share + (1 - share);
  return {
    rgb: primary.map(
      channel => (255 * alpha * share + channel * (1 - share)) / mixedAlpha
    ),
    alpha: mixedAlpha,
  };
}

/**
 * The selected tab's surface. Behind dark text the default white overlay only
 * adds contrast, so it stays. Behind light text it stays where the text still
 * reaches `minContrast` on it. Otherwise the tab is shaded with black instead:
 * enough for the text to reach `minContrast`, and enough for the selection to
 * stand out at kMinSelectionContrast where kMaxSelectionShade allows it.
 *
 * @param {number[]} text - The primary text colour.
 * @param {number} opacity - The primary text opacity.
 * @param {number[][]} backgrounds - Every colour the tab may be drawn on.
 * @param {object} style - `light` (light text), `primary` and `minContrast`.
 * @returns {{shade: ?number, surfaces: number[][]}} `shade` is the black
 *   overlay's alpha, or null for the default surface; `surfaces` are the
 *   resulting colours over each background.
 */
export function selectedTabSurface(
  text,
  opacity,
  backgrounds,
  { light, primary, minContrast = kMinTextContrast }
) {
  const overlay = defaultSelectionOverlay(primary, light);
  const lightened = backgrounds.map(background =>
    composite(overlay.rgb, overlay.alpha, background)
  );
  if (!light || worstContrast(text, opacity, lightened) >= minContrast) {
    return { shade: null, surfaces: lightened };
  }
  // The least shade that lets the text reach minContrast; usually the first.
  let textShade = null;
  for (let percent = 1; percent <= 100 && textShade === null; percent++) {
    const shaded = backgrounds.map(background =>
      composite(kBlack, percent / 100, background)
    );
    if (worstContrastOn(shaded)(text, opacity) >= minContrast) {
      textShade = percent / 100;
    }
  }
  // Black shading only darkens, so the selection's contrast grows with it.
  // Only shades up to the cap matter.
  const separation = percent =>
    Math.min(
      ...backgrounds.map(background =>
        contrastRatio(composite(kBlack, percent / 100, background), background)
      )
    );
  const capPercent = Math.round(kMaxSelectionShade * 100);
  let separationShade = null;
  if (separation(capPercent) >= kMinSelectionContrast) {
    let fails = 0;
    let pass = capPercent;
    while (pass - fails > 1) {
      const middle = Math.floor((fails + pass) / 2);
      if (separation(middle) >= kMinSelectionContrast) {
        pass = middle;
      } else {
        fails = middle;
      }
    }
    separationShade = pass / 100;
  }
  const shade = Math.max(
    textShade ?? kMaxSelectionShade,
    Math.min(separationShade ?? kMaxSelectionShade, kMaxSelectionShade)
  );
  return {
    shade,
    surfaces: backgrounds.map(background =>
      composite(kBlack, shade, background)
    ),
  };
}
