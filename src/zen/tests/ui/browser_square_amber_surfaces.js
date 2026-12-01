/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// With the square amber preset on in a light window, popups, the expanded
// URL bar, toasts and the Library (space cards, Snoozed) follow the preset's
// dark palette instead of the window scheme or the space's own colours.

const kSurface = "rgb(30, 33, 36)"; // #1e2124
const kText = "rgb(238, 230, 216)"; // #eee6d8
const kToastTitle = "zen-live-folder-rss-invalid-url-title";

ChromeUtils.defineESModuleGetters(this, {
  UrlbarTestUtils: "resource://testing-common/UrlbarTestUtils.sys.mjs",
  ZenTabSnoozeStore: "resource:///modules/zen/ZenTabSnoozeStore.sys.mjs",
});
UrlbarTestUtils.init(this);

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

function scheme(el) {
  return getComputedStyle(el).colorScheme;
}

add_setup(async function () {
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
      ["zen.view.window.scheme", 1],
    ],
  });
  // A light, textured space: its scheme, gradient and grain must not leak.
  const ws = gZenWorkspaces.getActiveWorkspace();
  ws.theme = gZenThemePicker.constructor.getTheme(
    themeColors([[250, 250, 240]]),
    0.8,
    0.3
  );
  gZenWorkspaces.saveWorkspace(ws);
  gZenThemePicker.onWorkspaceChange(gZenWorkspaces.getActiveWorkspace());
});

// A closed popup can report a stale scheme, so popups are checked open.
async function openAppMenu() {
  const shown = BrowserTestUtils.waitForEvent(PanelUI.panel, "popupshown");
  PanelUI.show();
  await shown;
  return PanelUI.panel;
}

async function closePopup(popup) {
  const hidden = BrowserTestUtils.waitForEvent(popup, "popuphidden");
  popup.hidePopup();
  await hidden;
}

// Like tabs/head.js: anchor the menu to the tab with a trigger event.
async function openTabMenu(tab) {
  const tabMenu = document.getElementById("tabContextMenu");
  const shown = BrowserTestUtils.waitForEvent(tabMenu, "popupshown");
  const trigger = new Event("");
  tab.dispatchEvent(trigger);
  tabMenu.openPopup(tab, "end_after", 0, 0, true, false, trigger);
  await shown;
  return tabMenu;
}

add_task(async function test_popups_and_urlbar_follow_the_preset() {
  if (matchMedia("(forced-colors: active)").matches) {
    ok(true, "The preset leaves colours to the system in forced colours");
    return;
  }
  let appMenu = await openAppMenu();
  is(scheme(appMenu), "light", "Precondition: panels follow the light window");
  await closePopup(appMenu);

  await SpecialPowers.pushPrefEnv({ set: [["zen.theme.square-amber", true]] });
  appMenu = await openAppMenu();
  is(scheme(appMenu), "dark", "The app menu panel uses the dark scheme");
  await closePopup(appMenu);

  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "https://example.com/"
  );
  const tabMenu = await openTabMenu(tab);
  is(scheme(tabMenu), "dark", "The tab context menu uses the dark scheme");
  const snoozeMenu = document.getElementById("context_zenSnoozeTab");
  if (snoozeMenu && !snoozeMenu.hasAttribute("disabled")) {
    const snoozePopup = document.getElementById("context_zenSnoozeTabPopup");
    const shown = BrowserTestUtils.waitForEvent(snoozePopup, "popupshown");
    snoozeMenu.openMenu(true);
    await shown;
    is(scheme(snoozePopup), "dark", "The snooze submenu uses the dark scheme");
  } else {
    ok(false, "The tab context menu offers the snooze submenu");
  }
  await closePopup(tabMenu);
  BrowserTestUtils.removeTab(tab);

  await UrlbarTestUtils.promiseAutocompleteResultPopup({
    window,
    waitForFocus: SimpleTest.waitForFocus,
    value: "example",
  });
  info(`URL bar breakout-extend: ${gURLBar.hasAttribute("breakout-extend")}`);
  is(scheme(gURLBar), "dark", "The open URL bar uses the dark scheme");
  await UrlbarTestUtils.promisePopupClose(window, () => gURLBar.blur());

  await SpecialPowers.popPrefEnv();
  appMenu = await openAppMenu();
  is(scheme(appMenu), "light", "Turning the preset off restores the panels");
  await closePopup(appMenu);
});

add_task(async function test_toasts_follow_the_preset() {
  if (matchMedia("(forced-colors: active)").matches) {
    return;
  }
  await SpecialPowers.pushPrefEnv({ set: [["zen.theme.square-amber", true]] });
  const container = document.getElementById("zen-toast-container");
  await gZenUIManager.showToast(kToastTitle, { timeout: 1000 });
  const toast = container.querySelector(".zen-toast");
  ok(toast, "A toast is shown");
  is(scheme(container), "dark", "Toasts use the dark scheme");
  const style = getComputedStyle(toast);
  is(style.backgroundColor, kSurface, "The toast uses the preset surface");
  is(style.backgroundImage, "none", "The toast paints no accent gradient");
  is(style.color, kText, "The toast text uses the preset text colour");
  await TestUtils.waitForCondition(
    () => !container.querySelector(".zen-toast"),
    "The toast goes away"
  );
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_library_space_cards_follow_the_preset() {
  if (matchMedia("(forced-colors: active)").matches) {
    return;
  }
  // Opening the spaces view reports a ResizeObserver loop (gh-16192).
  ignoreAllUncaughtExceptions();
  await SpecialPowers.pushPrefEnv({
    set: [
      ["zen.theme.square-amber", true],
      ["zen.library.enabled", true],
      ["zen.library.last-tab", "history"],
    ],
  });
  const Library = customElements.get("zen-library");
  const library = document.querySelector("zen-library");
  Library.toggle("spaces");
  await TestUtils.waitForCondition(
    () =>
      Library.libraryProgress === 1 && !library.hasAttribute("transitioning"),
    "The library settles open"
  );
  const section = document.querySelector("zen-library-spaces-section");
  await section.updateComplete;
  const card = await TestUtils.waitForCondition(
    () =>
      section.querySelector(
        `.zen-library-space[data-uuid="${gZenWorkspaces.activeWorkspace}"]`
      ),
    "The active space has a card"
  );
  const background = card.querySelector(".zen-library-space-background");
  is(scheme(card), "dark", "The card uses the dark scheme");
  is(scheme(background), "dark", "The card background uses the dark scheme");
  is(getComputedStyle(card).color, kText, "Card text uses the preset colour");
  const paint = getComputedStyle(background, "::after");
  is(paint.backgroundColor, kSurface, "The card paints the preset surface");
  is(paint.backgroundImage, "none", "The card paints no space gradient");
  is(
    getComputedStyle(background.querySelector(".zen-browser-grain")).display,
    "none",
    "The card shows no space grain"
  );

  Library.toggle();
  await TestUtils.waitForCondition(
    () => !Library.isLibraryOpen && Library.libraryProgress === 0,
    "The library settles closed"
  );
  library.activeTab = "history";
  await library.updateComplete;
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_library_snoozed_section_follows_the_preset() {
  if (matchMedia("(forced-colors: active)").matches) {
    return;
  }
  await SpecialPowers.pushPrefEnv({
    set: [
      ["zen.theme.square-amber", true],
      ["zen.library.enabled", true],
      ["zen.library.last-tab", "history"],
    ],
  });
  const id = "square-amber-surfaces";
  await ZenTabSnoozeStore.add([
    {
      id,
      url: "https://example.com/?square-amber",
      title: "Saved page",
      snoozedAt: Date.now(),
      wakeAt: null,
    },
  ]);
  const Library = customElements.get("zen-library");
  const library = document.querySelector("zen-library");
  Library.toggle("snoozed");
  await TestUtils.waitForCondition(
    () =>
      Library.libraryProgress === 1 &&
      !library.hasAttribute("transitioning") &&
      library.activeTab === "snoozed",
    "The library opens on the snoozed tabs"
  );
  const row = await TestUtils.waitForCondition(
    () => library.querySelector("zen-library-snoozed-section .zen-library-row"),
    "The saved tab is listed"
  );
  const section = row.closest("zen-library-snoozed-section");
  is(scheme(section), "dark", "The Snoozed section uses the dark scheme");
  is(
    getComputedStyle(row.querySelector(".zen-library-row-title")).color,
    kText,
    "Snoozed rows use the preset text colour"
  );

  Library.toggle();
  await TestUtils.waitForCondition(
    () => !Library.isLibraryOpen && Library.libraryProgress === 0,
    "The library settles closed"
  );
  library.activeTab = "history";
  await library.updateComplete;
  await ZenTabSnoozeStore.remove([id]);
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_urlbar_takes_the_preset_fill_and_outline() {
  if (matchMedia("(forced-colors: active)").matches) {
    return;
  }
  const kCollapsed = "rgb(30, 33, 36)"; // #1e2124, visible on the sidebar
  const kOpen = "rgb(18, 20, 22)"; // #121416
  const kAmber = "rgb(239, 163, 79)"; // #efa34f
  const background = gURLBar.querySelector(".urlbar-background");
  const hasAmberOutline = style =>
    style.outlineStyle === "solid" &&
    style.outlineWidth === "1px" &&
    style.outlineColor === kAmber;

  // Keep the pointer off the URL bar: hovering it changes its fill.
  await EventUtils.promiseNativeMouseEvent({
    type: "mousemove",
    target: gBrowser.selectedBrowser,
    atCenter: true,
  });
  await SpecialPowers.pushPrefEnv({ set: [["zen.theme.square-amber", true]] });
  for (const [name, pref] of [
    ["dark", 0],
    ["light", 1],
  ]) {
    await SpecialPowers.pushPrefEnv({
      set: [["zen.view.window.scheme", pref]],
    });
    gURLBar.blur();
    await TestUtils.waitForCondition(
      () => !gURLBar.hasAttribute("focused"),
      "The URL bar is not focused"
    );
    // The native pointer move is processed asynchronously, and the hover
    // fill fades out; check the resting fill only after both have settled.
    await TestUtils.waitForCondition(
      () => !gURLBar.matches(":hover"),
      "The URL bar is not hovered"
    );
    await Promise.allSettled(
      background.getAnimations().map(animation => animation.finished)
    );
    // On a cold start the hover tint can still be painted for a moment after
    // the pointer has left; the resting fill must arrive, or this times out.
    await TestUtils.waitForCondition(
      () => getComputedStyle(background).backgroundColor === kCollapsed,
      `${name} window: the collapsed URL bar settles on the preset surface`
    ).catch(() => {});
    let style = getComputedStyle(background);
    is(
      style.backgroundColor,
      kCollapsed,
      `${name} window: the collapsed URL bar paints the preset surface`
    );
    ok(!hasAmberOutline(style), `${name} window: no outline while unfocused`);

    gURLBar.focus();
    await TestUtils.waitForCondition(
      () => gURLBar.hasAttribute("focused"),
      "The URL bar is focused"
    );
    style = getComputedStyle(background);
    ok(
      hasAmberOutline(style),
      `${name} window: the focused URL bar shows the amber outline ` +
        `(${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor})`
    );

    await UrlbarTestUtils.promiseAutocompleteResultPopup({
      window,
      waitForFocus: SimpleTest.waitForFocus,
      value: "example",
    });
    style = getComputedStyle(background);
    is(
      style.backgroundColor,
      kOpen,
      `${name} window: the open URL bar paints the preset field colour`
    );
    ok(
      hasAmberOutline(style),
      `${name} window: the focused URL bar shows the amber outline ` +
        `(${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor})`
    );
    await UrlbarTestUtils.promisePopupClose(window, () => gURLBar.blur());
    await SpecialPowers.popPrefEnv();
  }
  await SpecialPowers.popPrefEnv();
});
