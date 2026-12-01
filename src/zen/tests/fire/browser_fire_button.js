/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { ZenFire, FIREPROOF_PERMISSION } = ChromeUtils.importESModule(
  "resource:///modules/zen/ZenFire.sys.mjs"
);
const { globalActions } = ChromeUtils.importESModule(
  "resource:///modules/ZenUBGlobalActions.sys.mjs"
);
const { PlacesUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PlacesUtils.sys.mjs"
);
const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs"
);
const { PromptTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PromptTestUtils.sys.mjs"
);
const { TabStateFlusher } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs"
);

const FIREPROOF_PAGE = "https://example.com/";
const BURNED_PAGE = "https://example.org/";

async function storeLogin(browser, name) {
  await SpecialPowers.spawn(browser, [name], login => {
    content.document.cookie = `${login}=1; max-age=3600; path=/`;
    content.localStorage.setItem(login, "1");
  });
}

async function storedLogin(browser, name) {
  return SpecialPowers.spawn(browser, [name], login =>
    content.localStorage.getItem(login)
  );
}

function cookieNames(host, originAttributes = {}) {
  return Services.cookies
    .getCookiesFromHost(host, originAttributes)
    .map(cookie => cookie.name);
}

add_setup(async function () {
  registerCleanupFunction(async () => {
    Services.perms.removeByType(FIREPROOF_PERMISSION);
    Services.cookies.removeAll();
    await PlacesUtils.history.clear();
  });
});

function closedTabUrls() {
  return SessionStore.getClosedTabDataForWindow(window).flatMap(closed =>
    closed.state.entries.map(entry => entry.url)
  );
}

add_task(async function test_burn_keeps_fireproof_logins() {
  const fireproofTab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    FIREPROOF_PAGE
  );
  await storeLogin(fireproofTab.linkedBrowser, "fireproof_login");
  const burnedTab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    BURNED_PAGE
  );
  await storeLogin(burnedTab.linkedBrowser, "burned_login");
  ZenFire.setFireproof(
    ZenFire.siteForURI(fireproofTab.linkedBrowser.currentURI),
    true
  );
  await PlacesUtils.history.insertMany([
    { url: FIREPROOF_PAGE + "history", visits: [{}] },
    { url: BURNED_PAGE + "history", visits: [{}] },
  ]);
  const closedTab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    BURNED_PAGE + "closed"
  );
  await TabStateFlusher.flush(closedTab.linkedBrowser);
  BrowserTestUtils.removeTab(closedTab);
  await TestUtils.waitForCondition(
    () => closedTabUrls().includes(BURNED_PAGE + "closed"),
    "The closed tab is recorded"
  );

  const privateWindow = await BrowserTestUtils.openNewBrowserWindow({
    private: true,
  });
  const privateTab = await BrowserTestUtils.openNewForegroundTab(
    privateWindow.gBrowser,
    BURNED_PAGE
  );
  await storeLogin(privateTab.linkedBrowser, "private_login");

  const result = await ZenFire.burn();

  Assert.deepEqual(
    cookieNames("example.com"),
    ["fireproof_login"],
    "The fireproof site keeps its cookie"
  );
  Assert.deepEqual(
    cookieNames("example.org"),
    [],
    "The other site's cookie is burned"
  );
  Assert.deepEqual(
    cookieNames("example.org", { privateBrowsingId: 1 }),
    ["private_login"],
    "Private browsing cookies are untouched"
  );
  ok(result.clearedSites.includes("example.org"), "example.org was cleared");
  ok(!result.clearedSites.includes("example.com"), "example.com was kept");
  ok(ZenFire.isFireproof("example.com"), "The fireproof mark survives");
  ok(
    await PlacesUtils.history.hasVisits(FIREPROOF_PAGE + "history"),
    "The fireproof site keeps its history"
  );
  ok(
    !(await PlacesUtils.history.hasVisits(BURNED_PAGE + "history")),
    "The other site's history is burned"
  );
  ok(
    !closedTabUrls().includes(BURNED_PAGE + "closed"),
    "Recently closed tabs of the burned site are forgotten"
  );

  await TestUtils.waitForCondition(
    () => !burnedTab.isConnected,
    "The burned site's tab closes"
  );
  ok(fireproofTab.isConnected, "The fireproof site's tab stays open");
  ok(privateTab.isConnected, "The private window's tab stays open");
  is(
    await storedLogin(fireproofTab.linkedBrowser, "fireproof_login"),
    "1",
    "The fireproof site keeps its site storage"
  );

  await BrowserTestUtils.closeWindow(privateWindow);
  await BrowserTestUtils.withNewTab(BURNED_PAGE, async browser => {
    is(
      await storedLogin(browser, "burned_login"),
      null,
      "The burned site's storage is gone"
    );
  });
  BrowserTestUtils.removeTab(fireproofTab);
  Services.perms.removeByType(FIREPROOF_PERMISSION);
});

add_task(
  async function test_burn_from_a_selected_pinned_tab_of_a_burned_site() {
    const keptTab = await BrowserTestUtils.openNewForegroundTab(
      gBrowser,
      "about:robots"
    );
    const pinnedTab = await BrowserTestUtils.openNewForegroundTab(
      gBrowser,
      BURNED_PAGE + "?selected"
    );
    gBrowser.pinTab(pinnedTab);
    gBrowser.selectedTab = pinnedTab;

    // Burn through the dialog, as a user would from this tab.
    const accepted = new Promise(resolve => {
      Services.obs.addObserver(function observer(subject) {
        if (subject.Dialog?.args?.promptType !== "confirmEx") {
          return;
        }
        Services.obs.removeObserver(observer, "common-dialog-loaded");
        subject.document.getElementById("commonDialog").acceptDialog();
        resolve();
      }, "common-dialog-loaded");
    });
    const burned = ZenFire.confirmAndBurn(window);
    await accepted;
    ok(await burned, "The burn ran");

    ok(pinnedTab.isConnected, "The selected pinned tab stays");
    ok(
      pinnedTab.hasAttribute("pending"),
      "The selected pinned tab is unloaded"
    );
    ok(!pinnedTab.selected, "Another tab is selected instead");
    const toastLabel = await TestUtils.waitForCondition(() =>
      document.querySelector("#zen-toast-container .zen-toast label")
    );
    is(
      toastLabel.getAttribute("data-l10n-id"),
      "zen-fire-burned-toast",
      "The toast reports a complete burn, not a partial one"
    );

    BrowserTestUtils.removeTab(keptTab);
    gBrowser.unpinTab(pinnedTab);
    BrowserTestUtils.removeTab(pinnedTab);
  }
);

add_task(async function test_burn_unloads_pinned_tabs_of_burned_sites() {
  const pinnedTab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    BURNED_PAGE
  );
  gBrowser.pinTab(pinnedTab);
  // Burning unloads the selected tab too, so select another one first.
  const otherTab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "about:robots"
  );

  await ZenFire.burn();

  ok(pinnedTab.isConnected, "The pinned tab stays");
  ok(pinnedTab.hasAttribute("pending"), "The pinned tab is unloaded");
  ok(otherTab.isConnected, "Tabs without a website stay");

  BrowserTestUtils.removeTab(otherTab);
  BrowserTestUtils.removeTab(pinnedTab);
});

add_task(async function test_burned_pinned_tab_loses_its_session_storage() {
  const pinnedTab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    BURNED_PAGE + "?pinned"
  );
  gBrowser.pinTab(pinnedTab);
  // Apps such as MSAL keep sign-in tokens in sessionStorage.
  await SpecialPowers.spawn(pinnedTab.linkedBrowser, [], () => {
    content.sessionStorage.setItem("token", "secret");
  });
  await TabStateFlusher.flush(pinnedTab.linkedBrowser);
  const otherTab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "about:robots"
  );

  await ZenFire.burn();
  ok(pinnedTab.hasAttribute("pending"), "The pinned tab is unloaded");

  // Selecting the tab again restores it from SessionStore.
  const restored = BrowserTestUtils.waitForEvent(pinnedTab, "SSTabRestored");
  gBrowser.selectedTab = pinnedTab;
  await restored;
  is(
    await SpecialPowers.spawn(pinnedTab.linkedBrowser, [], () =>
      content.sessionStorage.getItem("token")
    ),
    null,
    "The burned site's sessionStorage doesn't come back"
  );

  BrowserTestUtils.removeTab(otherTab);
  gBrowser.unpinTab(pinnedTab);
  BrowserTestUtils.removeTab(pinnedTab);
});

add_task(
  async function test_burning_a_parent_site_keeps_a_fireproof_subdomain() {
    // Firefox clears a site's cookies by label suffix, so burning "localhost"
    // by site would also clear the fireproof "app.localhost".
    const expiry = Date.now() + 3600 * 1000;
    for (const host of ["localhost", "app.localhost"]) {
      Services.cookies.add(
        host,
        "/",
        "session",
        "1",
        false,
        false,
        false,
        expiry,
        {},
        Ci.nsICookie.SAMESITE_LAX,
        Ci.nsICookie.SCHEME_HTTP
      );
    }
    ZenFire.setFireproof("app.localhost", true);

    const result = await ZenFire.burn();

    Assert.deepEqual(
      cookieNames("app.localhost"),
      ["session"],
      "The fireproof subdomain keeps its cookie"
    );
    Assert.deepEqual(
      cookieNames("localhost"),
      [],
      "The burned parent site loses its own cookie"
    );
    ok(result.clearedSites.includes("localhost"), "localhost was burned");
    Assert.deepEqual(
      result.failures,
      [],
      "Clearing by exact host works for every cleaner"
    );
    Services.perms.removeByType(FIREPROOF_PERMISSION);
    Services.cookies.removeAll();
  }
);

add_task(async function test_command_palette_marks_the_current_site() {
  const action = id => globalActions.find(a => a.l10nId === id);
  const mark = action("zen-action-mark-site-fireproof");
  const unmark = action("zen-action-remove-site-fireproof");
  ok(action("zen-action-burn-browsing-data"), "The burn action is listed");

  await BrowserTestUtils.withNewTab(FIREPROOF_PAGE, async () => {
    ok(mark.isAvailable(window), "A website can be marked");
    ok(!unmark.isAvailable(window), "It isn't fireproof yet");
    mark.command(window);
    ok(ZenFire.isFireproof("example.com"), "The site is now fireproof");
    ok(unmark.isAvailable(window), "The mark can be removed again");
    unmark.command(window);
    ok(!ZenFire.isFireproof("example.com"), "The mark is removed");
  });

  await BrowserTestUtils.withNewTab("about:robots", async () => {
    ok(!mark.isAvailable(window), "Pages without a site can't be marked");
  });
});

add_task(async function test_fire_button_shows_the_burning_state() {
  const burnAction = globalActions.find(
    a => a.l10nId === "zen-action-burn-browsing-data"
  );
  const widget = CustomizableUI.getWidget("zen-fire-button");
  ok(burnAction.isAvailable(window), "Burning is offered before a burn");
  ok(!widget.disabled, "The Fire button is enabled before a burn");

  const burning = ZenFire.burn();
  ok(ZenFire.isBurning, "A burn is running");
  ok(widget.disabled, "The Fire button is disabled while burning");
  ok(!burnAction.isAvailable(window), "The palette hides it while burning");
  await burning;

  ok(!widget.disabled, "The Fire button is enabled again");
  ok(burnAction.isAvailable(window), "The palette offers it again");
});

add_task(async function test_fire_button_is_a_customizable_widget() {
  const widget = CustomizableUI.getWidget("zen-fire-button");
  is(
    widget.provider,
    CustomizableUI.PROVIDER_API,
    "The Fire button is a registered widget"
  );
  is(
    CustomizableUI.getPlacementOfWidget("zen-fire-button"),
    null,
    "It starts in the Customize palette, not on a toolbar"
  );
});

add_task(async function test_placed_fire_button_says_it_is_burning() {
  CustomizableUI.addWidgetToArea("zen-fire-button", CustomizableUI.AREA_NAVBAR);
  try {
    const button = document.getElementById("zen-fire-button");
    ok(button, "The Fire button is on the toolbar");
    is(document.l10n.getAttributes(button).id, "zen-fire-button");

    const burning = ZenFire.burn();
    ok(button.hasAttribute("disabled"), "The button is disabled");
    is(
      document.l10n.getAttributes(button).id,
      "zen-fire-button-burning",
      "Its label and tooltip say a burn is running"
    );
    await burning;

    ok(!button.hasAttribute("disabled"), "The button is enabled again");
    is(
      document.l10n.getAttributes(button).id,
      "zen-fire-button",
      "Its label and tooltip are back"
    );
  } finally {
    CustomizableUI.removeWidgetFromArea("zen-fire-button");
  }
});

add_task(async function test_fire_button_moved_mid_burn_gets_its_label_back() {
  const button = () => document.getElementById("zen-fire-button");
  const burning = ZenFire.burn();
  // Placed while the burn runs, then moved back to the Customize palette.
  CustomizableUI.addWidgetToArea("zen-fire-button", CustomizableUI.AREA_NAVBAR);
  is(
    document.l10n.getAttributes(button()).id,
    "zen-fire-button-burning",
    "A button placed mid-burn says it is burning"
  );
  CustomizableUI.removeWidgetFromArea("zen-fire-button");
  await burning;

  CustomizableUI.addWidgetToArea("zen-fire-button", CustomizableUI.AREA_NAVBAR);
  try {
    ok(!button().hasAttribute("disabled"), "The button is enabled");
    is(
      document.l10n.getAttributes(button()).id,
      "zen-fire-button",
      "The button no longer says it is burning"
    );
  } finally {
    CustomizableUI.removeWidgetFromArea("zen-fire-button");
  }
});

add_task(async function test_burn_waits_for_a_leave_page_prompt() {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.require_user_interaction_for_beforeunload", false]],
  });
  try {
    // Leave (button 0) unloads the tab; Stay (button 1) keeps it loaded.
    for (const [answer, button] of [
      ["leave", 0],
      ["stay", 1],
    ]) {
      const pinned = await BrowserTestUtils.openNewForegroundTab(
        gBrowser,
        BURNED_PAGE + "?draft-" + answer
      );
      gBrowser.pinTab(pinned);
      // A web app with an unsaved draft.
      await SpecialPowers.spawn(pinned.linkedBrowser, [], () => {
        content.addEventListener("beforeunload", event => {
          event.preventDefault();
          event.returnValue = "";
        });
      });
      await TestUtils.waitForCondition(
        () => pinned.linkedBrowser.hasBeforeUnload,
        "The page asks before unloading"
      );
      const otherTab = await BrowserTestUtils.openNewForegroundTab(
        gBrowser,
        "about:robots"
      );
      try {
        const prompt = PromptTestUtils.waitForPrompt(pinned.linkedBrowser, {
          modalType: Services.prompt.MODAL_TYPE_CONTENT,
          promptType: "confirmEx",
        });
        let finished = false;
        const burn = ZenFire.burn().then(result => {
          finished = true;
          return result;
        });
        const dialog = await prompt;
        // The user takes longer than a couple of seconds to decide.
        await new Promise(resolve => setTimeout(resolve, 3000));
        ok(!finished, `${answer}: the burn waits for the answer`);
        await PromptTestUtils.handlePrompt(dialog, { buttonNumClick: button });
        const result = await burn;

        if (answer === "leave") {
          ok(pinned.hasAttribute("pending"), "Leave: the tab is unloaded");
          Assert.deepEqual(result.failures, [], "Leave: a complete burn");
        } else {
          ok(!pinned.hasAttribute("pending"), "Stay: the tab stays loaded");
          ok(
            result.failures.includes("tabs"),
            "Stay: the burn says it is partial"
          );
        }
      } finally {
        BrowserTestUtils.removeTab(otherTab);
        gBrowser.unpinTab(pinned);
        BrowserTestUtils.removeTab(pinned, { skipPermitUnload: true });
      }
    }
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});

// Keep this task last: on a build where the burn hangs, the burning state
// never clears and every later burn would be refused.
add_task(async function test_closing_a_window_mid_burn_doesnt_hang_the_burn() {
  // Opening a window can add tabs to this one (window sync); they are
  // closed again at the end.
  const originalTabs = new Set(gBrowser.tabs);
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    await TestUtils.waitForCondition(
      () => win.gZenStartup?.isReady,
      "The second window finished starting up"
    );
    await BrowserTestUtils.openNewForegroundTab(
      win.gBrowser,
      BURNED_PAGE + "?slow"
    );
    // Stand in for a tab that closes only after an animation, as Glance
    // tabs do: asked to close, it stays open for now.
    let askedToClose;
    const closeRequested = new Promise(resolve => (askedToClose = resolve));
    win.gBrowser.removeTabs = () => askedToClose();

    const burn = ZenFire.burn();
    await closeRequested;
    // The window closes while the burn waits for its tab.
    await BrowserTestUtils.closeWindow(win);

    const settled = await Promise.race([
      burn.then(() => true),
      new Promise(resolve => setTimeout(() => resolve(false), 5000)),
    ]);
    ok(settled, "The burn finishes although its window closed");
    ok(!ZenFire.isBurning, "No burn is running any more");
    ok(
      !CustomizableUI.getWidget("zen-fire-button").disabled,
      "The Fire button is enabled again"
    );
  } finally {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
    for (const tab of [...gBrowser.tabs]) {
      if (!originalTabs.has(tab)) {
        gBrowser.removeTab(tab, { animate: false, skipSessionStore: true });
      }
    }
  }
});

// Also on a hanging build, keep this last.
add_task(
  async function test_closing_a_window_mid_unload_doesnt_hang_the_burn() {
    const originalTabs = new Set(gBrowser.tabs);
    const win = await BrowserTestUtils.openNewBrowserWindow();
    try {
      await TestUtils.waitForCondition(
        () => win.gZenStartup?.isReady,
        "The second window finished starting up"
      );
      const pinned = await BrowserTestUtils.openNewForegroundTab(
        win.gBrowser,
        BURNED_PAGE + "?pinned-slow"
      );
      win.gBrowser.pinTab(pinned);
      // Pinned tabs and Essentials are synced into every window. Here, this
      // window's copy pretends to unload and stays loaded...
      gBrowser.explicitUnloadTabs = async () => {};
      // ...and the second window's unload waits for the page's permission to
      // unload, which never comes once its window has closed.
      let askedToUnload;
      const unloadRequested = new Promise(resolve => (askedToUnload = resolve));
      win.gBrowser.explicitUnloadTabs = () => {
        askedToUnload();
        return new Promise(() => {});
      };

      const burn = ZenFire.burn();
      await unloadRequested;
      await BrowserTestUtils.closeWindow(win);

      const settled = await Promise.race([
        burn.then(() => true),
        new Promise(resolve => setTimeout(() => resolve(false), 5000)),
      ]);
      ok(settled, "The burn finishes although its window closed mid-unload");
      ok(!ZenFire.isBurning, "No burn is running any more");
      ok(
        !CustomizableUI.getWidget("zen-fire-button").disabled,
        "The Fire button is enabled again"
      );
    } finally {
      delete gBrowser.explicitUnloadTabs;
      if (!win.closed) {
        await BrowserTestUtils.closeWindow(win);
      }
      for (const tab of [...gBrowser.tabs]) {
        if (!originalTabs.has(tab)) {
          if (tab.pinned) {
            gBrowser.unpinTab(tab);
          }
          gBrowser.removeTab(tab, { animate: false, skipSessionStore: true });
        }
      }
    }
  }
);
