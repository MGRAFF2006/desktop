/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The square amber preset must win over the colours a space writes onto its
// own elements (gradient, text colour, scheme), not only over :root.

const kAmberBackground = "rgb(18, 20, 22)"; // #121416
const kAmberText = "rgb(238, 230, 216)"; // #eee6d8

const kThemes = [
  { name: "very-light", colors: [[250, 250, 240]] },
  { name: "red", colors: [[255, 0, 0]] },
];
const kSchemes = [
  { name: "dark", pref: 0 },
  { name: "light", pref: 1 },
];

function themeColors(colors) {
  return colors.map((c, index) => ({
    c,
    isCustom: false,
    algorithm: "complementary",
    isPrimary: index === 0,
    lightness: 50,
    position: { x: 10 + index * 60, y: 10 + index * 60 },
    type: index === 0 ? "primary" : "undefined",
  }));
}

function rgba(css) {
  const c = InspectorUtils.colorToRGBA(css, document);
  return c && { rgb: [c.r, c.g, c.b], a: c.a };
}

function luminance(rgb) {
  const [r, g, b] = rgb.map(v => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function over(fg, alpha, bg) {
  return fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));
}

// The most common painted colour in the button's box is what its icon sits on.
async function paintedBackground(el) {
  const r = el.getBoundingClientRect();
  const bitmap = await window.browsingContext.currentWindowGlobal.drawSnapshot(
    new DOMRect(
      Math.floor(r.x),
      Math.floor(r.y),
      Math.ceil(r.width),
      Math.ceil(r.height)
    ),
    1,
    "white"
  );
  const canvas = document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas"
  );
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const counts = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const [mode] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return mode.split(",").map(Number);
}

function visibleToolbarButton() {
  const candidates = [
    document.getElementById("reload-button"),
    ...gNavToolbox.querySelectorAll("toolbarbutton:not([disabled])"),
  ];
  return candidates.find(button => {
    const icon = button?.querySelector(".toolbarbutton-icon");
    return icon && icon.getBoundingClientRect().width > 0;
  });
}

async function applyTheme(colors, texture = 0) {
  const ws = gZenWorkspaces.getActiveWorkspace();
  ws.theme = gZenThemePicker.constructor.getTheme(
    themeColors(colors),
    0.8,
    texture
  );
  gZenWorkspaces.saveWorkspace(ws);
  const active = gZenWorkspaces.getActiveWorkspace();
  gZenThemePicker.onWorkspaceChange(active);
  const rendered = gZenThemePicker.getGradientForWorkspace(active);
  const wsEl = gZenWorkspaces.workspaceElement(active.uuid);
  // The space has written its own values; the preset has to beat them.
  await TestUtils.waitForCondition(
    () =>
      wsEl.style.getPropertyValue("--toolbox-textcolor") ===
        rendered.paletteStyles["--toolbox-textcolor"] &&
      gZenThemePicker.browserBackgroundElement.style
        .getPropertyValue("--zen-main-browser-background")
        .trim() !== "",
    "Space wrote its inline theme values"
  );
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  // The background ::before fades its colour (inactive-window transition),
  // so it reaches the preset colour only once that transition ends.
  const animations = gZenThemePicker.browserBackgroundElement.getAnimations({
    subtree: true,
  });
  for (const animation of animations) {
    info(
      `Waiting for ${animation.transitionProperty ?? animation.animationName} ` +
        `on ${animation.effect?.pseudoElement ?? "element"}`
    );
  }
  await Promise.allSettled(animations.map(animation => animation.finished));
  return wsEl;
}

add_task(async function test_square_amber_beats_space_theme() {
  await gZenWorkspaces.promiseInitialized;
  const uuid = gZenWorkspaces.activeWorkspace;
  const originalTheme = structuredClone(
    gZenWorkspaces.getActiveWorkspace().theme ?? null
  );
  registerCleanupFunction(() => {
    const ws = gZenWorkspaces.getWorkspaceFromId(uuid);
    ws.theme = originalTheme ?? gZenThemePicker.constructor.getTheme([], 0.5);
    gZenWorkspaces.saveWorkspace(ws);
    gZenThemePicker.onWorkspaceChange(ws);
  });

  await SpecialPowers.pushPrefEnv({
    set: [
      ["zen.theme.use-system-colors", false],
      ["zen.theme.square-amber", true],
    ],
  });
  if (matchMedia("(forced-colors: active)").matches) {
    ok(true, "The preset leaves colours to the system in forced colours");
    await SpecialPowers.popPrefEnv();
    return;
  }

  for (const scheme of kSchemes) {
    await SpecialPowers.pushPrefEnv({
      set: [["zen.view.window.scheme", scheme.pref]],
    });
    for (const theme of kThemes) {
      const id = `${theme.name} space, ${scheme.name} window`;
      const wsEl = await applyTheme(theme.colors);

      for (const el of [
        document.getElementById("browser"),
        wsEl,
        gZenThemePicker.browserBackgroundElement,
      ]) {
        is(
          getComputedStyle(el).colorScheme,
          "dark",
          `${id}: #${el.id || el.localName} uses the dark scheme`
        );
      }

      for (const element of [
        gZenThemePicker.browserBackgroundElement,
        gZenThemePicker.toolbarBackgroundElement,
      ]) {
        for (const pseudo of ["::after", "::before"]) {
          const style = getComputedStyle(element, pseudo);
          is(
            style.backgroundColor,
            element === gZenThemePicker.browserBackgroundElement
              ? kAmberBackground
              : "rgb(30, 33, 36)",
            `${id}: #${element.id}${pseudo} paints the preset colour`
          );
          is(
            style.backgroundImage,
            "none",
            `${id}: #${element.id}${pseudo} paints no space gradient`
          );
        }
      }

      const wsStyle = getComputedStyle(wsEl);
      is(
        wsStyle.getPropertyValue("--toolbox-textcolor").trim(),
        "#eee6d8",
        `${id}: sidebar text token is the preset colour`
      );
      is(wsStyle.color, kAmberText, `${id}: sidebar text is the preset colour`);
      is(
        wsStyle.getPropertyValue("--zen-primary-color").trim(),
        "#efa34f",
        `${id}: sidebar accent is amber`
      );

      const button = visibleToolbarButton();
      ok(button, `${id}: a toolbar button is visible`);
      const icon = button.querySelector(".toolbarbutton-icon");
      const bg = await paintedBackground(button);
      const fill =
        rgba(getComputedStyle(icon).fill) || rgba(getComputedStyle(icon).color);
      const alpha =
        fill.a *
        parseFloat(getComputedStyle(icon).opacity) *
        parseFloat(getComputedStyle(button).opacity);
      const iconRatio = contrast(over(fill.rgb, alpha, bg), bg);
      Assert.greaterOrEqual(
        iconRatio,
        3,
        `${id}: #${button.id} icon ${getComputedStyle(icon).fill} on rgb(${bg}) reaches 3:1 (${iconRatio.toFixed(2)})`
      );
      const text = rgba(wsStyle.color);
      const textRatio = contrast(over(text.rgb, text.a, bg), bg);
      Assert.greaterOrEqual(
        textRatio,
        4.5,
        `${id}: sidebar text on rgb(${bg}) reaches 4.5:1 (${textRatio.toFixed(2)})`
      );

      // Secondary text (space name, New Tab, sublabels) follows the preset's
      // text colour, on the sidebar and on the selected tab.
      const name = wsEl.querySelector(".zen-current-workspace-indicator-name");
      const secondary = rgba(getComputedStyle(name).color);
      const selectedBackground =
        gBrowser.selectedTab.querySelector(".tab-background");
      const selectedBg = await paintedBackground(selectedBackground);
      Assert.greater(
        luminance(selectedBg),
        luminance([30, 33, 36]),
        `${id}: the selected tab keeps the preset's light surface, not the space's shading (rgb(${selectedBg}))`
      );
      const label = rgba(
        getComputedStyle(gBrowser.selectedTab.querySelector(".tab-label")).color
      );
      for (const [what, color, surface] of [
        ["secondary text", secondary, bg],
        ["selected tab label", label, selectedBg],
        ["secondary text on the selected tab", secondary, selectedBg],
      ]) {
        const ratio = contrast(over(color.rgb, color.a, surface), surface);
        Assert.greaterOrEqual(
          ratio,
          4.5,
          `${id}: ${what} on rgb(${surface}) reaches 4.5:1 (${ratio.toFixed(2)})`
        );
      }
    }
    await SpecialPowers.popPrefEnv();
  }
  await SpecialPowers.popPrefEnv();
});

function sameColor(a, b) {
  const [x, y] = [rgba(a), rgba(b)];
  return (
    x &&
    y &&
    x.rgb.every((v, i) => Math.abs(v - y.rgb[i]) <= 1) &&
    Math.abs(x.a - y.a) < 0.01
  );
}

add_task(async function test_space_colours_return_when_preset_is_off() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["zen.theme.use-system-colors", false],
      ["zen.view.window.scheme", 1],
      ["zen.theme.square-amber", true],
    ],
  });
  if (matchMedia("(forced-colors: active)").matches) {
    ok(true, "The preset leaves colours to the system in forced colours");
    await SpecialPowers.popPrefEnv();
    return;
  }
  // A space that resolves light, so the scheme checks below can only pass
  // once the preset's dark scheme is gone.
  const wsEl = await applyTheme([[250, 250, 240]], 0.3);
  const bgEl = gZenThemePicker.browserBackgroundElement;
  is(
    getComputedStyle(bgEl, "::after").backgroundColor,
    kAmberBackground,
    "Precondition: the preset paints the background"
  );
  is(wsEl.style.colorScheme, "light", "Precondition: the space resolves light");
  is(
    getComputedStyle(wsEl).colorScheme,
    "dark",
    "Precondition: the preset overrides the space scheme"
  );

  await SpecialPowers.pushPrefEnv({ set: [["zen.theme.square-amber", false]] });
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  await Promise.allSettled(
    bgEl.getAnimations({ subtree: true }).map(animation => animation.finished)
  );

  const wsStyle = getComputedStyle(wsEl);
  const spaceText = wsEl.style.getPropertyValue("--toolbox-textcolor");
  is(
    wsStyle.getPropertyValue("--toolbox-textcolor").trim(),
    spaceText,
    "The space's text colour is back"
  );
  ok(
    sameColor(wsStyle.color, spaceText),
    `Sidebar text paints the space colour again (${wsStyle.color})`
  );
  is(
    wsStyle.getPropertyValue("--zen-primary-color").trim(),
    wsEl.style.getPropertyValue("--zen-primary-color"),
    "The space's accent is back"
  );
  is(wsStyle.colorScheme, "light", "The space's own light scheme is back");
  is(
    getComputedStyle(document.getElementById("browser")).colorScheme,
    "light",
    "#browser follows the light space again"
  );

  const gradient = bgEl.style
    .getPropertyValue("--zen-main-browser-background")
    .trim();
  const after = getComputedStyle(bgEl, "::after");
  isnot(
    after.backgroundColor,
    kAmberBackground,
    "The background no longer paints the preset colour"
  );
  if (rgba(gradient)) {
    ok(
      sameColor(after.backgroundColor, gradient),
      `The background paints the space colour ${gradient} again`
    );
  } else {
    isnot(after.backgroundImage, "none", "The space gradient is painted again");
  }
  is(
    getComputedStyle(bgEl.querySelector(".zen-browser-grain")).display,
    "flex",
    "The space grain is shown again"
  );

  await SpecialPowers.popPrefEnv();
  await SpecialPowers.popPrefEnv();
});
