/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { ZenTabSnoozeStore } = ChromeUtils.importESModule(
  "resource:///modules/zen/ZenTabSnoozeStore.sys.mjs"
);

const { PromiseTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PromiseTestUtils.sys.mjs"
);

// Firefox 160's tab context menu asks for a string it doesn't ship.
PromiseTestUtils.allowMatchingRejectionsGlobally(/menu-bookmark-tab/);

const { TabStateFlusher } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs"
);
const { ZenSessionStore } = ChromeUtils.importESModule(
  "resource:///modules/zen/ZenSessionManager.sys.mjs"
);
const { globalActions } = ChromeUtils.importESModule(
  "resource:///modules/ZenUBGlobalActions.sys.mjs"
);

const Library = customElements.get("zen-library");
const PAGE = "https://example.com/browser/";

async function forgetAllSnoozedTabs() {
  const entries = await ZenTabSnoozeStore.getEntries();
  await ZenTabSnoozeStore.remove(entries.map(entry => entry.id));
}

registerCleanupFunction(forgetAllSnoozedTabs);

async function openPage(url = PAGE) {
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  return tab;
}

function openTabFor(url) {
  return gBrowser.tabs.find(
    tab => !tab.closing && tab.linkedBrowser.currentURI.spec === url
  );
}

// Opens the tab context menu for a tab like tabs/head.js does, without
// depending on where the sidebar lays the tab out (on the Linux test
// machines a right-click at the tab's center can land in the content).
async function openTabMenu(tab) {
  const win = tab.documentGlobal;
  const tabMenu = win.document.getElementById("tabContextMenu");
  const shown = BrowserTestUtils.waitForEvent(tabMenu, "popupshown");
  const trigger = new win.Event("");
  tab.dispatchEvent(trigger);
  tabMenu.openPopup(tab, "end_after", 0, 0, true, false, trigger);
  await shown;
  Assert.equal(win.TabContextMenu.contextTab, tab, "the menu is for the tab");
  return tabMenu;
}

async function storedOnDisk() {
  // Every change resolves only once written, so the file is current here.
  return (await IOUtils.readJSON(ZenTabSnoozeStore.path)).tabs;
}

add_task(async function test_snooze_closes_the_tab_and_wake_brings_it_back() {
  await gZenWorkspaces.promiseInitialized;
  await forgetAllSnoozedTabs();
  const selected = gBrowser.selectedTab;
  const tab = await openPage();
  const spaceId = tab.getAttribute("zen-workspace-id");
  const title = tab.label;

  Assert.ok(gZenTabSnooze.canSnooze(tab), "an ordinary page can be snoozed");
  const closed = BrowserTestUtils.waitForTabClosing(tab);
  await gZenTabSnooze.snoozeTabs([tab], "tomorrow");
  await closed;

  const [entry] = await ZenTabSnoozeStore.getEntries();
  Assert.equal(entry.url, PAGE, "the address is kept");
  Assert.equal(entry.workspaceId, spaceId, "the space is kept");
  Assert.greater(entry.wakeAt, Date.now(), "it wakes in the future");
  Assert.deepEqual(
    (await storedOnDisk()).map(item => item.id),
    [entry.id],
    "and it is in the profile"
  );
  Assert.ok(!openTabFor(PAGE), "the tab is closed");

  const opened = BrowserTestUtils.waitForEvent(
    gBrowser.tabContainer,
    "TabOpen"
  );
  await ZenTabSnoozeStore.wake([entry.id], { window });
  const woken = (await opened).target;
  Assert.equal(gBrowser.selectedTab, selected, "focus is not stolen");
  Assert.equal(
    woken.getAttribute("zen-workspace-id"),
    spaceId,
    "it is back in its space"
  );
  Assert.ok(!woken.linkedPanel, "it stays unloaded until it is used");
  Assert.equal(woken.label, title, "it keeps its title while unloaded");
  Assert.deepEqual(
    await ZenTabSnoozeStore.getEntries(),
    [],
    "no longer snoozed"
  );
  Assert.deepEqual(await storedOnDisk(), [], "nor in the profile");
  BrowserTestUtils.removeTab(woken);
});

add_task(async function test_a_woken_tab_is_kept_in_the_session() {
  await forgetAllSnoozedTabs();
  const url = `${PAGE}?session`;
  const tab = await openPage(url);
  const title = tab.label;
  const spaceId = tab.getAttribute("zen-workspace-id");
  await gZenTabSnooze.snoozeTabs([tab], "tomorrow");
  const [entry] = await ZenTabSnoozeStore.getEntries();
  const opened = BrowserTestUtils.waitForEvent(
    gBrowser.tabContainer,
    "TabOpen"
  );
  await ZenTabSnoozeStore.wake([entry.id], { window });
  const woken = (await opened).target;
  await TestUtils.waitForCondition(() => woken.id, "window sync names it");

  const pageOf = tabData =>
    tabData?.entries[(tabData.index || tabData.entries.length) - 1];
  const state = JSON.parse(SessionStore.getBrowserState());
  const saved = state.windows
    .flatMap(win => win.tabs)
    .find(tabData => tabData.zenSyncId === woken.id);
  Assert.equal(pageOf(saved)?.url, url, "the session has its address");
  Assert.equal(pageOf(saved)?.title, title, "and its title");
  Assert.equal(saved?.zenWorkspace, spaceId, "and its space");

  // Zen restores the next start from the sidebar data it collects from
  // this state, so the woken tab must make it in there too.
  ZenSessionStore.saveState(state, true);
  const kept = ZenSessionStore.getSidebarData().tabs.find(
    tabData => tabData.zenSyncId === woken.id
  );
  Assert.equal(pageOf(kept)?.url, url, "Zen keeps it for the next start");
  Assert.equal(kept?.zenWorkspace, spaceId, "in its space");
  BrowserTestUtils.removeTab(woken);
});

add_task(async function test_the_tab_menu_offers_presets_and_save_for_later() {
  await forgetAllSnoozedTabs();
  const tab = await openPage();
  const tabMenu = await openTabMenu(tab);

  const menu = document.getElementById("context_zenSnoozeTab");
  Assert.ok(
    !menu.hasAttribute("disabled"),
    "Snooze is offered for an ordinary page"
  );
  const popup = document.getElementById("context_zenSnoozeTabPopup");
  const popupShown = BrowserTestUtils.waitForEvent(popup, "popupshown");
  menu.openMenu(true);
  await popupShown;

  const presets = [...popup.querySelectorAll("menuitem")].map(
    item => item.dataset.preset
  );
  Assert.ok(presets.includes("tomorrow"), "tomorrow morning is offered");
  Assert.equal(presets.at(-1), "until-reopened", "save for later comes last");
  await document.l10n.translateFragment(popup);
  for (const item of popup.querySelectorAll("menuitem")) {
    Assert.ok(item.label, `${item.dataset.preset} has a label`);
  }

  const closed = BrowserTestUtils.waitForTabClosing(tab);
  const hidden = BrowserTestUtils.waitForEvent(tabMenu, "popuphidden");
  popup.activateItem(popup.querySelector('[data-preset="until-reopened"]'));
  await hidden;
  await closed;
  await TestUtils.waitForCondition(
    async () => (await ZenTabSnoozeStore.getEntries()).length === 1,
    "the tab is saved"
  );
  const [entry] = await ZenTabSnoozeStore.getEntries();
  Assert.equal(entry.wakeAt, null, "saved for later never wakes by itself");
  await forgetAllSnoozedTabs();
});

add_task(async function test_the_menu_follows_the_tab_it_is_opened_on() {
  const page = await openPage();
  const about = BrowserTestUtils.addTab(gBrowser, "about:robots");
  await BrowserTestUtils.browserLoaded(about.linkedBrowser);
  const menu = document.getElementById("context_zenSnoozeTab");
  for (const [tab, offered] of [
    [page, true],
    [about, false],
    [page, true],
  ]) {
    const tabMenu = await openTabMenu(tab);
    Assert.equal(
      !menu.hasAttribute("disabled"),
      offered,
      `Snooze is ${offered ? "offered" : "disabled"} for ${tab.linkedBrowser.currentURI.spec}`
    );
    const hidden = BrowserTestUtils.waitForEvent(tabMenu, "popuphidden");
    tabMenu.hidePopup();
    await hidden;
  }
  BrowserTestUtils.removeTab(about);
  BrowserTestUtils.removeTab(page);
});

add_task(async function test_multiselected_tabs_are_snoozed_together() {
  await forgetAllSnoozedTabs();
  const first = await openPage(`${PAGE}?first`);
  const second = await openPage(`${PAGE}?second`);
  gBrowser.selectedTab = first;
  gBrowser.addToMultiSelectedTabs(second);
  await gZenTabSnooze.snoozeTabs(gBrowser.selectedTabs, "next-week");
  await TestUtils.waitForCondition(
    () => !openTabFor(`${PAGE}?first`) && !openTabFor(`${PAGE}?second`),
    "both tabs close"
  );
  const urls = (await ZenTabSnoozeStore.getEntries()).map(entry => entry.url);
  Assert.deepEqual(urls.sort(), [`${PAGE}?first`, `${PAGE}?second`]);
  await forgetAllSnoozedTabs();
});

add_task(async function test_an_overdue_tab_wakes_into_the_space_in_use() {
  await forgetAllSnoozedTabs();
  const selected = gBrowser.selectedTab;
  const opened = BrowserTestUtils.waitForEvent(
    gBrowser.tabContainer,
    "TabOpen"
  );
  await ZenTabSnoozeStore.add([
    {
      id: "overdue-test",
      url: `${PAGE}?overdue`,
      title: "Overdue",
      workspaceId: "a-space-that-was-deleted",
      snoozedAt: Date.now() - 1000,
      wakeAt: Date.now() - 1,
    },
  ]);
  const woken = (await opened).target;
  Assert.equal(
    woken.getAttribute("zen-workspace-id"),
    gZenWorkspaces.activeWorkspace,
    "a deleted space falls back to the one in use"
  );
  Assert.equal(gBrowser.selectedTab, selected, "focus is not stolen");
  await TestUtils.waitForCondition(
    async () => !(await ZenTabSnoozeStore.getEntries()).length,
    "it is no longer snoozed"
  );
  BrowserTestUtils.removeTab(woken);
});

add_task(
  async function test_snoozing_from_another_window_leaves_nothing_to_reopen() {
    await forgetAllSnoozedTabs();
    const tabsBefore = new Set(gBrowser.tabs);
    const win = await BrowserTestUtils.openNewBrowserWindow();
    await win.gZenWorkspaces.promiseInitialized;
    await TestUtils.waitForCondition(
      () => win.gZenTabSnooze.ready,
      "the second window can take snoozed tabs"
    );
    const closedUrls = w =>
      SessionStore.getClosedTabDataForWindow(w).map(
        data => data.state.entries[(data.state.index || 1) - 1]?.url
      );
    // Each page is shown in this window; the second window has a blank copy.
    // Pages that have been open a while have their history in the session.
    const openShownHere = async url => {
      const tab = await openPage(url);
      await TabStateFlusher.flush(tab.linkedBrowser);
      const copy = await TestUtils.waitForCondition(
        () => win.document.getElementById(tab.id),
        "the tab is mirrored into the second window"
      );
      return { tab, copy };
    };
    // Late tab state updates can still add a closed tab after it is gone.
    const settle = () => new Promise(resolve => setTimeout(resolve, 500));

    // Control: closing the copy normally lets this window reopen the page,
    // so the check below can see a closed tab when there is one.
    const closedUrl = `${PAGE}?closed-from-another-window`;
    const closed = await openShownHere(closedUrl);
    win.gBrowser.removeTab(closed.copy);
    await TestUtils.waitForCondition(
      () => !closed.tab.isConnected,
      "closing the copy closes the page too"
    );
    await settle();
    Assert.ok(
      closedUrls(window).includes(closedUrl),
      "a page closed from the other window can be reopened here"
    );

    const url = `${PAGE}?from-another-window`;
    const { tab, copy } = await openShownHere(url);
    Assert.ok(win.gZenTabSnooze.canSnooze(copy), "the copy can be snoozed");
    await win.gZenTabSnooze.snoozeTabs([copy], "tomorrow");
    await TestUtils.waitForCondition(
      () => !tab.isConnected,
      "the copy showing the page closes as well"
    );
    await settle();
    Assert.ok(
      !closedUrls(window).includes(url),
      "a snoozed page can't be reopened from closed tabs here"
    );
    Assert.ok(
      !closedUrls(win).includes(url),
      "nor in the window it was snoozed from"
    );
    Assert.deepEqual(
      (await ZenTabSnoozeStore.getEntries()).map(entry => entry.url),
      [url],
      "it is snoozed once"
    );
    await BrowserTestUtils.closeWindow(win);
    // The second window's own tabs were mirrored into this one.
    for (const extra of gBrowser.tabs.filter(t => !tabsBefore.has(t))) {
      BrowserTestUtils.removeTab(extra);
    }
    await forgetAllSnoozedTabs();
  }
);

add_task(async function test_save_for_later_needs_the_library() {
  await SpecialPowers.pushPrefEnv({ set: [["zen.library.enabled", false]] });
  await forgetAllSnoozedTabs();
  const tab = await openPage(`${PAGE}?no-library`);
  const tabMenu = await openTabMenu(tab);
  const popup = document.getElementById("context_zenSnoozeTabPopup");
  const popupShown = BrowserTestUtils.waitForEvent(popup, "popupshown");
  document.getElementById("context_zenSnoozeTab").openMenu(true);
  await popupShown;
  const presets = [...popup.querySelectorAll("menuitem")].map(
    item => item.dataset.preset
  );
  Assert.ok(presets.includes("tomorrow"), "timed snoozes are still offered");
  Assert.ok(!presets.includes("until-reopened"), "save for later is not");
  Assert.ok(!popup.querySelector("menuseparator"), "nor its separator");
  const hidden = BrowserTestUtils.waitForEvent(tabMenu, "popuphidden");
  tabMenu.hidePopup();
  await hidden;

  gBrowser.selectedTab = tab;
  const action = id => globalActions.find(item => item.l10nId === id);
  Assert.ok(
    action("zen-action-snooze-tab").isAvailable(window),
    "the palette still snoozes until tomorrow"
  );
  Assert.ok(
    !action("zen-action-save-tab-for-later").isAvailable(window),
    "the palette doesn't save for later"
  );
  Assert.ok(
    !action("zen-action-show-snoozed-tabs").isAvailable(window),
    "nor show the snoozed tabs"
  );

  await gZenTabSnooze.snoozeTabs([tab], "until-reopened");
  Assert.ok(tab.isConnected && !tab.closing, "the tab stays open");
  Assert.deepEqual(await ZenTabSnoozeStore.getEntries(), [], "nothing saved");
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_private_windows_cannot_snooze() {
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const tab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, PAGE);
  Assert.ok(!win.gZenTabSnooze.canSnooze(tab), "private tabs are not kept");
  await win.gZenTabSnooze.snoozeTabs([tab], "tomorrow");
  Assert.ok(!tab.closing, "the private tab stays open");
  Assert.deepEqual(await ZenTabSnoozeStore.getEntries(), [], "nothing stored");

  const tabMenu = await openTabMenu(tab);
  Assert.ok(
    win.document
      .getElementById("context_zenSnoozeTab")
      .hasAttribute("disabled"),
    "Snooze is disabled in private windows"
  );
  tabMenu.hidePopup();
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_the_library_lists_and_forgets_snoozed_tabs() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["zen.library.enabled", true],
      ["zen.library.last-tab", "history"],
    ],
  });
  await forgetAllSnoozedTabs();
  await ZenTabSnoozeStore.add([
    {
      id: "library-test",
      url: `${PAGE}?library`,
      title: "Saved page",
      snoozedAt: Date.now(),
      wakeAt: null,
    },
  ]);

  gZenTabSnooze.showSnoozedTabs();
  const library = document.querySelector("zen-library");
  await TestUtils.waitForCondition(
    () => Library.libraryProgress === 1 && library.activeTab === "snoozed",
    "the library opens on the snoozed tabs"
  );
  const section = await TestUtils.waitForCondition(
    () =>
      library.querySelector("zen-library-snoozed-section .zen-library-row") &&
      library.querySelector("zen-library-snoozed-section"),
    "the saved tab is listed"
  );
  Assert.equal(
    section.querySelector(".zen-library-row-title").textContent,
    "Saved page"
  );

  section
    .querySelector('[data-l10n-id="library-snoozed-forget-button"]')
    .click();
  await TestUtils.waitForCondition(
    () => section.querySelector(".zen-library-empty"),
    "the list is empty after deleting"
  );
  Assert.deepEqual(await ZenTabSnoozeStore.getEntries(), []);

  Library.toggle();
  await TestUtils.waitForCondition(
    () => !Library.isLibraryOpen && Library.libraryProgress === 0,
    "the library closes"
  );
});
