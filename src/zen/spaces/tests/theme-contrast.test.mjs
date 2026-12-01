/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */
import assert from "node:assert/strict";
import test from "node:test";

import {
  composite,
  contrastRatio,
  defaultSelectionOverlay,
  kMinTextContrast,
  kSelectionOverlay,
  prefersLightText,
  readableScheme,
  readableTextColor,
  secondaryTextOpacity,
  selectedTabSurface,
  worstContrast,
} from "../ZenThemeContrast.mjs";
import { baseGradientColors, srgbGradientSamples } from "../ZenGradientMix.mjs";
import { readFileSync } from "node:fs";
import {
  referenceSecondaryTextOpacity,
  referenceSelectedTabSurface,
} from "./theme-contrast-reference.mjs";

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
  // The text before AA was enforced: the accent blended 12% into black, or
  // into white for light text, at 90% (titleColors and toolbarTextStyles).
  const kExpected = {
    veryLight: "rgba(24, 7, 7, 0.9)",
    veryDark: "rgba(248, 232, 232, 0.9)",
  };
  for (const [name, expected] of Object.entries(kExpected)) {
    const text = chooseText([200, 60, 60], [kBackgrounds[name]]);
    assert.equal(`rgba(${text.rgb.join(", ")}, ${text.opacity})`, expected);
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

// What the generator does after choosing the primary text: the selected tab
// surface, then secondary text that holds on the gradient and that surface.
function palette(accent, backgrounds) {
  const preferLight = prefersLightText(accent, [backgrounds[0]], kStyle);
  const light = readableScheme(accent, backgrounds, { ...kStyle, preferLight });
  const text = readableTextColor(accent, backgrounds, { ...kStyle, light });
  const selection = selectedTabSurface(text.rgb, text.opacity, backgrounds, {
    light,
    primary: accent,
  });
  const secondary = secondaryTextOpacity(text.rgb, text.opacity, [
    ...backgrounds,
    ...selection.surfaces,
  ]);
  return { light, text, selection, secondary };
}

test("the default selection overlay matches the CSS color-mix", () => {
  // Firefox resolved the dark-scheme rule for a grey space to
  // color(srgb 0.887321 0.887321 0.887321 / 0.22) in the native probe.
  const { rgb, alpha } = defaultSelectionOverlay([128, 128, 128], true);
  assert.equal((rgb[0] / 255).toFixed(4), "0.8873");
  assert.equal(alpha.toFixed(3), "0.221");
  const light = defaultSelectionOverlay([128, 128, 128], false);
  assert.equal(light.alpha.toFixed(3), "0.804");
});

test("secondary text is dimmer where AA allows and never below AA", () => {
  for (const [name, background] of Object.entries(kBackgrounds)) {
    const { text, selection, secondary } = palette(background, [background]);
    assert.ok(secondary <= text.opacity, name);
    if (text.contrast < kMinTextContrast) {
      continue;
    }
    for (const surface of [background, ...selection.surfaces]) {
      const ratio = contrastRatio(
        composite(text.rgb, secondary, surface),
        surface
      );
      assert.ok(
        ratio >= kMinTextContrast,
        `${name}: secondary ${secondary} has ${ratio.toFixed(2)}:1 on ${surface}`
      );
    }
  }
  // On a very dark space it keeps the old 70% look.
  const dark = palette([10, 10, 30], [kBackgrounds.veryDark]);
  assert.equal(dark.secondary, Math.round(dark.text.opacity * 700) / 1000);
});

test("secondary text matches primary text where primary is at the limit", () => {
  const navy = [10, 10, 60];
  const yellow = [255, 240, 120];
  const text = readableTextColor(navy, [navy, yellow], {
    ...kStyle,
    light: true,
  });
  assert.equal(
    secondaryTextOpacity(text.rgb, text.opacity, [navy, yellow]),
    text.opacity
  );
});

test("the selected tab keeps its look wherever its label already reaches AA", () => {
  for (const name of ["veryLight", "veryDark", "teal"]) {
    const { selection } = palette(kBackgrounds[name], [kBackgrounds[name]]);
    assert.equal(selection.shade, null, name);
  }
});

test("mid-tone selected tabs are shaded so the label reaches AA and stands out", () => {
  // Accents and painted backgrounds measured in the native probe (dark scheme,
  // full intensity), where the label fell to 3.26, 4.04 and 3.80.
  const kFailing = {
    grey: [
      [128, 128, 128],
      [115, 115, 115],
    ],
    red: [
      [255, 0, 0],
      [227, 2, 2],
    ],
    magenta: [
      [200, 0, 200],
      [178, 2, 178],
    ],
  };
  for (const [name, [accent, background]] of Object.entries(kFailing)) {
    const { light, text, selection } = palette(accent, [background]);
    assert.ok(light, `${name} uses light text`);
    const lightened = defaultSelectionOverlay(accent, true);
    const before = composite(lightened.rgb, lightened.alpha, background);
    assert.ok(
      worstContrast(text.rgb, text.opacity, [before]) < kMinTextContrast,
      `${name}: the default surface is the failing case`
    );
    assert.ok(selection.shade > 0 && selection.shade <= 0.5, name);
    assert.ok(
      worstContrast(text.rgb, text.opacity, selection.surfaces) >=
        kMinTextContrast,
      name
    );
    assert.ok(
      contrastRatio(selection.surfaces[0], background) >
        contrastRatio(before, background),
      `${name}: the selection stands out more than before`
    );
  }
});

// A two-colour theme whose Oklab mix dips below AA between its stops: blue to
// dark red, painted at full intensity (alpha 0.88) over the light underlay.
const kDipColors = [
  [13, 29, 241],
  [152, 9, 44],
];

function paintOverWhite(rgb) {
  return rgb.map(channel => Math.round(channel * 0.88 + 255 * 0.12));
}

test("text is checked against the colours between gradient stops", () => {
  const stops = kDipColors.map(paintOverWhite);
  const between = baseGradientColors(kDipColors).map(({ rgb }) =>
    paintOverWhite(rgb)
  );
  const stopsOnly = chooseText(kDipColors[0], stops);
  assert.ok(stopsOnly.contrast >= kMinTextContrast, "the stops pass");
  assert.ok(
    worstContrast(stopsOnly.rgb, stopsOnly.opacity, between) < kMinTextContrast,
    "but the painted gradient dips below AA between them"
  );
  const sampled = chooseText(kDipColors[0], [...stops, ...between]);
  assert.ok(
    worstContrast(sampled.rgb, sampled.opacity, [...stops, ...between]) >=
      kMinTextContrast
  );
  const { text, selection, secondary } = palette(kDipColors[0], [
    ...stops,
    ...between,
  ]);
  assert.ok(
    worstContrast(text.rgb, secondary, [...stops, ...between]) >=
      kMinTextContrast,
    "secondary text holds along the gradient too"
  );
  assert.ok(
    worstContrast(text.rgb, text.opacity, selection.surfaces) >=
      kMinTextContrast,
    "and so does the label on the selected tab"
  );
});

test("custom-colour gradients are sampled as CSS mixes them", () => {
  const samples = srgbGradientSamples([
    [0, 0, 0],
    [255, 255, 255],
  ]);
  assert.equal(samples.length, 10);
  assert.deepEqual(samples[0], [255 / 11, 255 / 11, 255 / 11]);
});

// Theme backgrounds over both underlays and three intensities, plus two-colour
// gradients with their painted samples: a spread of the cases the generator
// feeds these functions.
function* representativeThemes() {
  const levels = [0, 64, 128, 192, 255];
  const underlays = [
    [255, 255, 255],
    [19, 19, 19],
  ];
  for (const r of levels) {
    for (const g of levels) {
      for (const b of levels) {
        for (const underlay of underlays) {
          for (const alpha of [0.2, 0.5, 0.88]) {
            yield [[r, g, b], [composite([r, g, b], alpha, underlay)]];
          }
        }
      }
    }
  }
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return Math.floor((seed / 2147483647) * 256);
  };
  for (let i = 0; i < 150; i++) {
    const colors = [
      [random(), random(), random()],
      [random(), random(), random()],
    ];
    for (const underlay of underlays) {
      const paint = rgb => composite(rgb, 0.88, underlay).map(Math.round);
      yield [
        colors[0],
        [
          ...colors.map(paint),
          ...baseGradientColors(colors).map(({ rgb }) => paint(rgb)),
        ],
      ];
    }
  }
}

test("the faster searches give exactly the reference results", () => {
  let cases = 0;
  for (const [accent, backgrounds] of representativeThemes()) {
    const preferLight = prefersLightText(accent, [backgrounds[0]], kStyle);
    const light = readableScheme(accent, backgrounds, {
      ...kStyle,
      preferLight,
    });
    const text = readableTextColor(accent, backgrounds, { ...kStyle, light });
    const style = { light, primary: accent };
    const selection = selectedTabSurface(
      text.rgb,
      text.opacity,
      backgrounds,
      style
    );
    assert.deepEqual(
      selection,
      referenceSelectedTabSurface(text.rgb, text.opacity, backgrounds, style),
      `selected tab for ${accent} on ${backgrounds[0]}`
    );
    const all = [...backgrounds, ...selection.surfaces];
    assert.equal(
      secondaryTextOpacity(text.rgb, text.opacity, all),
      referenceSecondaryTextOpacity(text.rgb, text.opacity, all),
      `secondary text for ${accent} on ${backgrounds[0]}`
    );
    cases++;
  }
  assert.equal(cases, 1050);
});

test("the CSS selected-tab rule matches the overlay the model uses", () => {
  const css = readFileSync(
    new URL("../zen-workspaces.css", import.meta.url),
    "utf8"
  );
  const rule = css.slice(css.indexOf("--tab-background-color-selected:"));
  const [darkText, lightText] = [
    ...rule.matchAll(/rgba\(255, 255, 255, ([\d.]+)\) (\d+)%/g),
  ]
    .slice(0, 2)
    .map(([, alpha, share]) => ({
      alpha: Number(alpha),
      share: Number(share) / 100,
    }));
  // light-dark(): the first value is for the light scheme, i.e. dark text.
  assert.deepEqual({ darkText, lightText }, kSelectionOverlay);
});

test("labels and secondary text reach AA on the default selected surface", () => {
  for (const [name, background] of Object.entries(kBackgrounds)) {
    const { text, selection, secondary } = palette(background, [background]);
    if (selection.shade !== null || text.contrast < kMinTextContrast) {
      continue;
    }
    for (const [label, opacity] of [
      ["label", text.opacity],
      ["secondary", secondary],
    ]) {
      assert.ok(
        worstContrast(text.rgb, opacity, selection.surfaces) >=
          kMinTextContrast,
        `${name}: ${label} on the lightened selected tab`
      );
    }
  }
});
