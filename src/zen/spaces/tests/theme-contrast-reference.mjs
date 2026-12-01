/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

// The first, straightforward versions of secondaryTextOpacity and
// selectedTabSurface: linear scans over every step. The faster versions in
// ZenThemeContrast.mjs must give exactly the same results.

import {
  composite,
  contrastRatio,
  defaultSelectionOverlay,
  kMinTextContrast,
  worstContrast,
} from "../ZenThemeContrast.mjs";

export function referenceSecondaryTextOpacity(text, opacity, backgrounds) {
  const minContrast = kMinTextContrast + 0.05;
  const full = Math.round(opacity * 1000);
  for (let permille = Math.round(full * 0.7); permille < full; permille++) {
    if (worstContrast(text, permille / 1000, backgrounds) >= minContrast) {
      return permille / 1000;
    }
  }
  return opacity;
}

export function referenceSelectedTabSurface(
  text,
  opacity,
  backgrounds,
  { light, primary }
) {
  const overlay = defaultSelectionOverlay(primary, light);
  const lightened = backgrounds.map(background =>
    composite(overlay.rgb, overlay.alpha, background)
  );
  if (!light || worstContrast(text, opacity, lightened) >= kMinTextContrast) {
    return { shade: null, surfaces: lightened };
  }
  let textShade = null;
  let separationShade = null;
  for (let percent = 1; percent <= 100; percent++) {
    const shade = percent / 100;
    const shaded = backgrounds.map(background =>
      composite([0, 0, 0], shade, background)
    );
    if (
      textShade === null &&
      worstContrast(text, opacity, shaded) >= kMinTextContrast
    ) {
      textShade = shade;
    }
    if (
      separationShade === null &&
      Math.min(
        ...shaded.map((surface, i) => contrastRatio(surface, backgrounds[i]))
      ) >= 3
    ) {
      separationShade = shade;
    }
  }
  const shade = Math.max(
    textShade ?? 0.5,
    Math.min(separationShade ?? 0.5, 0.5)
  );
  return {
    shade,
    surfaces: backgrounds.map(background =>
      composite([0, 0, 0], shade, background)
    ),
  };
}
