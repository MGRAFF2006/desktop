/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The square amber preset gives every menupopup the dark scheme. Web page
// <select> dropdowns are menupopups too, so their items must stay readable
// on a light page, also when the page sets only a text colour.

const PAGE =
  "data:text/html," +
  encodeURIComponent(`<!doctype html>
<body style="background: white; color: black">
  <select id="plain">
    <option>First</option><option>Second option</option><option>Third</option>
  </select>
  <select id="colored" style="color: #333">
    <option>First</option><option>Second option</option><option>Third</option>
  </select>
  <select id="options-colored">
    <option style="color: #333">First</option>
    <option style="color: #333">Second option</option>
    <option style="color: #333">Third</option>
  </select>
</body>`);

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

// What the dropdown paints behind its items: the page's colour, which
// SelectParent passes as a background image, or the panel background.
function paintedBackground(popup, item) {
  const content = popup.shadowRoot?.querySelector('[part~="content"]');
  for (const el of [item, content, popup]) {
    if (!el) {
      continue;
    }
    const style = getComputedStyle(el);
    const image = style.backgroundImage.match(/(?:rgba?|color)\([^)]*\)/);
    if (image) {
      return rgba(image[0]).rgb;
    }
    const color = rgba(style.backgroundColor);
    if (color && color.a > 0.5) {
      return color.rgb;
    }
  }
  return null;
}

async function openSelect(browser, id) {
  const shown = BrowserTestUtils.waitForEvent(
    window,
    "popupshown",
    true,
    event => event.target.parentNode?.id === "ContentSelectDropdown"
  );
  await BrowserTestUtils.synthesizeMouseAtCenter(`#${id}`, {}, browser);
  return (await shown).target;
}

async function closePopup(popup) {
  const hidden = BrowserTestUtils.waitForEvent(popup, "popuphidden");
  popup.hidePopup();
  await hidden;
}

add_task(async function test_select_dropdowns_stay_readable() {
  if (matchMedia("(forced-colors: active)").matches) {
    ok(true, "The preset leaves colours to the system in forced colours");
    return;
  }
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    for (const amber of [false, true]) {
      for (const [scheme, pref] of [
        ["light", 1],
        ["dark", 0],
      ]) {
        await SpecialPowers.pushPrefEnv({
          set: [
            ["zen.theme.square-amber", amber],
            ["zen.view.window.scheme", pref],
          ],
        });
        for (const id of ["plain", "colored", "options-colored"]) {
          const where = `${amber ? "amber" : "plain"} ${scheme} window, #${id}`;
          const popup = await openSelect(browser, id);
          const items = [...popup.querySelectorAll("menuitem")].filter(
            item => !item.hasAttribute("_moz-menuactive")
          );
          ok(items.length, `${where}: the dropdown lists its options`);
          for (const item of items) {
            const bg = paintedBackground(popup, item);
            const text = rgba(getComputedStyle(item).color);
            ok(bg && text, `${where}: item colours resolve`);
            if (!bg || !text) {
              continue;
            }
            const ratio = contrast(over(text.rgb, text.a, bg), bg);
            Assert.greaterOrEqual(
              ratio,
              4.5,
              `${where}: "${item.label}" ${getComputedStyle(item).color} on ` +
                `rgb(${bg.map(Math.round)}) reaches 4.5:1 (${ratio.toFixed(2)})`
            );
          }
          await closePopup(popup);
        }
        await SpecialPowers.popPrefEnv();
      }
    }
  });
});
