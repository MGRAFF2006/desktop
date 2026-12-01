/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The square amber preset gives every menupopup the dark scheme. Web page
// <select> dropdowns are menupopups too, so their items must stay readable
// on a light page: plain, and when the page styles the select. Page styles
// reach the dropdown only with dom.forms.select.customstyling (the Windows
// default), so the test turns it on. A transparent or translucent page
// background is painted over the dropdown's own -moz-Combobox fill.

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
  <select id="transparent" style="background: transparent; color: #222">
    <option>First</option><option>Second option</option><option>Third</option>
  </select>
  <select id="translucent" style="background: rgba(255, 255, 255, 0.3); color: #222">
    <option>First</option><option>Second option</option><option>Third</option>
  </select>
</body>`);
const SELECTS = [
  "plain",
  "colored",
  "options-colored",
  "transparent",
  "translucent",
];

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

// What a popup paints behind an item, composited bottom-up: the popup, its
// content part (where SelectParent puts the page's colour as a background
// image over -moz-Combobox), the list, then the item itself. Translucent
// layers are blended over what is beneath them.
function paintedBackground(popup, item) {
  const content = popup.shadowRoot?.querySelector('[part~="content"]');
  const layers = [popup, content, item.closest("richlistbox"), item];
  let base = null;
  for (const el of layers) {
    if (!el) {
      continue;
    }
    const style = getComputedStyle(el);
    const image = style.backgroundImage.match(/(?:rgba?|color)\([^)]*\)/);
    for (const css of [style.backgroundColor, image?.[0]]) {
      const color = css && rgba(css);
      if (!color || color.a === 0) {
        continue;
      }
      if (base) {
        base = over(color.rgb, color.a, base);
      } else if (color.a > 0.99) {
        base = color.rgb;
      }
    }
  }
  return base;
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
  await SpecialPowers.pushPrefEnv({
    set: [["dom.forms.select.customstyling", true]],
  });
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
        for (const id of SELECTS) {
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
  await SpecialPowers.popPrefEnv();
});

// Form history and saved-login suggestions are panels the preset also
// makes dark; their rows must keep 4.5:1 text in both window schemes.
const FIELD = "square-amber-history";
const FORM_PAGE =
  "https://example.com/document-builder.sjs?html=" +
  encodeURIComponent(`<!doctype html>
<body style="background: white; color: black">
  <form onsubmit="return false">
    <input id="history-input" name="${FIELD}" type="text">
  </form>
  <form action="https://example.com/submit" onsubmit="return false">
    <input id="user" name="user" type="text" autocomplete="username">
    <input id="pass" name="pass" type="password">
  </form>
</body>`);

// Suggestion rows and their text. Row markup differs between autocomplete
// versions (.ac-title-text, .line1-label, a row-item element with shadow
// DOM), so walk each row, shadow trees included, for visible elements that
// render text of their own.
function autocompleteRows(popup) {
  return [...popup.querySelectorAll("richlistitem")].filter(
    row =>
      !row.hasAttribute("collapsed") && row.getBoundingClientRect().height > 0
  );
}

function ownText(el) {
  const text = [...el.childNodes]
    .filter(node => node.nodeType === Node.TEXT_NODE)
    .map(node => node.textContent)
    .join("")
    .trim();
  if (text) {
    return text;
  }
  return ["label", "description"].includes(el.localName)
    ? (el.getAttribute("value") ?? "").trim()
    : "";
}

function textElements(row) {
  const found = [];
  const walk = node => {
    const root = node.openOrClosedShadowRoot ?? node.shadowRoot;
    for (const child of [...node.children, ...(root?.children ?? [])]) {
      if (ownText(child) && child.getBoundingClientRect().width > 0) {
        found.push(child);
      }
      walk(child);
    }
  };
  walk(row);
  return found;
}

// Text colour with the opacity of the element and its row applied.
function effectiveText(el) {
  const text = rgba(getComputedStyle(el).color);
  let alpha = text.a;
  for (
    let node = el;
    node && node.localName !== "panel";
    node = node.parentElement ?? node.getRootNode().host
  ) {
    alpha *= parseFloat(getComputedStyle(node).opacity);
  }
  return { rgb: text.rgb, a: alpha };
}

async function openAutocomplete(browser, inputId) {
  const popup = document.getElementById("PopupAutoComplete");
  await SpecialPowers.spawn(browser, [inputId], id => {
    const input = content.document.getElementById(id);
    input.value = "";
    input.focus();
  });
  const shown = BrowserTestUtils.waitForPopupEvent(popup, "shown");
  await BrowserTestUtils.synthesizeKey("KEY_ArrowDown", {}, browser);
  await shown;
  // Rows are appended after the popup shows.
  await TestUtils.waitForCondition(
    () => autocompleteRows(popup).some(row => textElements(row).length),
    `#${inputId}: suggestion rows are shown`
  );
  return popup;
}

add_task(async function test_autocomplete_popups_stay_readable() {
  if (matchMedia("(forced-colors: active)").matches) {
    ok(true, "The preset leaves colours to the system in forced colours");
    return;
  }
  const { FormHistory } = ChromeUtils.importESModule(
    "resource://gre/modules/FormHistory.sys.mjs"
  );
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.formfill.enable", true],
      ["signon.rememberSignons", true],
      ["signon.autofillForms", false],
    ],
  });
  await FormHistory.update({
    op: "add",
    fieldname: FIELD,
    value: "Remembered value",
  });
  const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(
    Ci.nsILoginInfo
  );
  login.init(
    "https://example.com",
    "https://example.com",
    null,
    "amber-user",
    "amber-pass",
    "user",
    "pass"
  );
  await Services.logins.addLoginAsync(login);
  registerCleanupFunction(async () => {
    await FormHistory.update({ op: "remove", fieldname: FIELD });
    await Services.logins.removeLoginAsync(login);
  });

  await BrowserTestUtils.withNewTab(FORM_PAGE, async browser => {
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
        for (const [name, inputId] of [
          ["form history", "history-input"],
          ["saved login", "user"],
        ]) {
          const where = `${amber ? "amber" : "plain"} ${scheme} window, ${name}`;
          const popup = await openAutocomplete(browser, inputId);
          for (const row of autocompleteRows(popup)) {
            if (row.hasAttribute("selected")) {
              continue;
            }
            // The first text in a row is its main label.
            const [el] = textElements(row);
            if (!el) {
              continue;
            }
            const bg = paintedBackground(popup, row);
            const text = effectiveText(el);
            ok(bg, `${where}: the row background resolves`);
            if (!bg) {
              continue;
            }
            const ratio = contrast(over(text.rgb, text.a, bg), bg);
            Assert.greaterOrEqual(
              ratio,
              4.5,
              `${where}: "${ownText(el)}" ${getComputedStyle(el).color} ` +
                `on rgb(${bg.map(Math.round)}) reaches 4.5:1 (${ratio.toFixed(2)})`
            );
          }
          const hidden = BrowserTestUtils.waitForPopupEvent(popup, "hidden");
          popup.hidePopup();
          await hidden;
        }
        await SpecialPowers.popPrefEnv();
      }
    }
  });
  await SpecialPowers.popPrefEnv();
});
