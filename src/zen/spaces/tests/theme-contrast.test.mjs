/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */
import assert from "node:assert/strict";
import test from "node:test";

import {
  contrastRatio,
  kMinTextContrast,
  prefersLightText,
  readableScheme,
  readableTextColor,
} from "../ZenThemeContrast.mjs";

// What ZenGradientGenerator asks for: text tinted 12% with the accent at 90%.
const kStyle = { tint: 0.12, opacity: 0.9 };

// Painted sidebar backgrounds, i.e. theme colours after compositing over the
// window underlay. The mid-tones are what a saturated colour at full
// intensity paints over the dark underlay.
const kBackgrounds = {
  veryLight: [250, 250, 240],
  veryDark: [10, 10, 30],
  midGrey: [118, 118, 118],
  red: [227, 2, 2],
  blue: [2, 2, 227],
  green: [2, 150, 2],
  magenta: [178, 2, 178],
  teal: [2, 134, 134],
  orange: [227, 116, 2],
};

// Text drawn at `opacity` over `background`, as the compositor paints it.
function painted(text, opacity, background) {
  return text.map((c, i) => c * opacity + background[i] * (1 - opacity));
}

function chooseText(accent, backgrounds) {
  const preferLight = prefersLightText(accent, [backgrounds[0]], kStyle);
  const light = readableScheme(accent, backgrounds, { ...kStyle, preferLight });
  return readableTextColor(accent, backgrounds, { ...kStyle, light });
}

test("contrast ratio matches the WCAG reference values", () => {
  assert.equal(contrastRatio([0, 0, 0], [255, 255, 255]), 21);
  assert.equal(contrastRatio([255, 255, 255], [0, 0, 0]), 21);
  // #767676 is the lightest grey that passes AA on white.
  assert.equal(
    contrastRatio([0x76, 0x76, 0x76], [255, 255, 255]).toFixed(2),
    "4.54"
  );
  assert.ok(contrastRatio([0x77, 0x77, 0x77], [255, 255, 255]) < 4.5);
});

test("sidebar text reaches AA on very light, very dark and saturated themes", () => {
  for (const [name, background] of Object.entries(kBackgrounds)) {
    // The accent is the unpainted colour; a painted background is close
    // enough for its tint.
    const text = chooseText(background, [background]);
    const ratio = contrastRatio(
      painted(text.rgb, text.opacity, background),
      background
    );
    assert.ok(
      ratio >= kMinTextContrast,
      `${name}: rgba(${text.rgb}, ${text.opacity}) has ${ratio.toFixed(2)}:1`
    );
  }
});

test("themes that already pass keep the tinted, translucent text", () => {
  for (const name of ["veryLight", "veryDark"]) {
    const background = kBackgrounds[name];
    const text = chooseText([200, 60, 60], [background]);
    assert.equal(text.opacity, kStyle.opacity, name);
    assert.notDeepEqual(text.rgb, [0, 0, 0], name);
    assert.notDeepEqual(text.rgb, [255, 255, 255], name);
  }
});

test("mid-tones get stronger text where the preferred text falls short", () => {
  const background = kBackgrounds.midGrey;
  const light = prefersLightText(background, [background], kStyle);
  const tinted = readableTextColor(background, [background], {
    ...kStyle,
    light,
    minContrast: 0,
  });
  assert.ok(
    tinted.contrast < kMinTextContrast,
    "the unadjusted text is the low-contrast case being fixed"
  );
  const text = chooseText(background, [background]);
  assert.ok(text.contrast >= kMinTextContrast);
  assert.ok(text.opacity > kStyle.opacity);
});

test("saturated red switches scheme when only light text can reach AA", () => {
  const background = kBackgrounds.red;
  assert.equal(
    prefersLightText(background, [background], kStyle),
    false,
    "the tint-based preference picks dark text"
  );
  assert.ok(
    readableTextColor(background, [background], { ...kStyle, light: false })
      .contrast < kMinTextContrast,
    "dark text cannot reach AA on this red"
  );
  assert.equal(
    readableScheme(background, [background], {
      ...kStyle,
      preferLight: false,
    }),
    true
  );
});

test("every gradient colour counts, and an impossible gradient keeps its scheme", () => {
  const navy = [10, 10, 60];
  const yellow = [255, 240, 120];
  // Light text passes on navy alone but not once yellow is in the gradient.
  assert.ok(chooseText(navy, [navy]).contrast >= kMinTextContrast);
  const text = readableTextColor(navy, [navy, yellow], {
    ...kStyle,
    light: true,
  });
  assert.ok(text.contrast < kMinTextContrast);
  assert.deepEqual(
    [text.rgb, text.opacity],
    [[255, 255, 255], 1],
    "the text goes as far as it can: opaque white"
  );
  for (const preferLight of [true, false]) {
    assert.equal(
      readableScheme(navy, [navy, yellow], { ...kStyle, preferLight }),
      preferLight,
      "neither scheme can pass, so switching would only move the problem"
    );
  }
});
