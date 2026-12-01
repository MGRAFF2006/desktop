/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { contrastRatio } = ChromeUtils.importESModule(
  "resource:///modules/zen/ZenThemeContrast.mjs"
);

// Very light, very dark and saturated mid-tone themes at full intensity,
// where the painted colour is closest to the picked one.
const kThemeColors = {
  "very light": [[250, 250, 240]],
  "very dark": [[10, 10, 30]],
  "mid grey": [[128, 128, 128]],
  "saturated red": [[255, 0, 0]],
  magenta: [[200, 0, 200]],
  teal: [[0, 150, 150]],
};

function theme(colors) {
  return {
    type: "gradient",
    gradientColors: colors.map((c, index) => ({
      c,
      isCustom: false,
      algorithm: "complementary",
      isPrimary: index === 0,
      lightness: 50,
      position: { x: 10 + index * 20, y: 10 },
      type: index === 0 ? "primary" : "undefined",
    })),
    opacity: 0.8,
    texture: 0,
  };
}

function rgba(cssColor) {
  const color = InspectorUtils.colorToRGBA(cssColor, document);
  return [[color.r, color.g, color.b], color.a];
}

add_task(async function test_SidebarTextReachesAAOnEveryScheme() {
  await gZenWorkspaces.promiseInitialized;
  const picker = gZenThemePicker;
  const previousOpacity = picker.currentOpacity;
  registerCleanupFunction(() => {
    picker.currentOpacity = previousOpacity;
  });
  for (const scheme of [0, 1]) {
    await SpecialPowers.pushPrefEnv({
      set: [
        ["zen.view.window.scheme", scheme],
        ["zen.theme.use-system-colors", false],
      ],
    });
    try {
      for (const [name, colors] of Object.entries(kThemeColors)) {
        const workspace = {
          uuid: `test-theme-text-contrast-${scheme}-${name}`,
          theme: theme(colors),
        };
        const rendered = picker.getGradientForWorkspace(workspace);
        const [text, alpha] = rgba(
          rendered.paletteStyles["--toolbox-textcolor"]
        );
        // The same opacity the gradient is rendered at.
        picker.currentOpacity = workspace.theme.opacity;
        const backgrounds = picker.toolbarTextBackgrounds(
          workspace.theme.gradientColors
        );
        const [secondary, secondaryAlpha] = rgba(
          rendered.paletteStyles["--toolbox-textcolor-secondary"]
        );
        Assert.deepEqual(secondary, text, `${name}: secondary is the same hue`);
        Assert.lessOrEqual(
          secondaryAlpha,
          alpha,
          `${name}: secondary is dimmer`
        );
        const shade = rendered.paletteStyles["--zen-selected-tab-surface"];
        const shadeAlpha = shade === "initial" ? 0 : rgba(shade)[1];
        for (const background of backgrounds) {
          const shaded = background.map(c => c * (1 - shadeAlpha));
          for (const [label, color, a, surface] of [
            ["text", text, alpha, background],
            ["secondary text", secondary, secondaryAlpha, background],
            ["text on a shaded selected tab", text, alpha, shaded],
          ]) {
            const painted = color.map((c, i) => c * a + surface[i] * (1 - a));
            Assert.greaterOrEqual(
              contrastRatio(painted, surface),
              4.5,
              `${name} (scheme ${scheme}): ${label} ${color}/${a} on ${surface}`
            );
          }
        }
        picker.invalidateGradientCache(workspace.uuid);
      }
    } finally {
      await SpecialPowers.popPrefEnv();
    }
  }
});
