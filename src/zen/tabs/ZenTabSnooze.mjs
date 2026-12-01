// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { nsZenDOMOperatedFeature } from "chrome://browser/content/zen-components/ZenCommonUtils.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  ZenTabSnoozeStore: "resource:///modules/zen/ZenTabSnoozeStore.sys.mjs",
  ContextualIdentityService:
    "resource://gre/modules/ContextualIdentityService.sys.mjs",
});
// The model has only named function exports, so use its whole namespace.
ChromeUtils.defineLazyGetter(lazy, "ZenTabSnoozeModel", () =>
  ChromeUtils.importESModule(
    "resource:///modules/zen/ZenTabSnoozeModel.sys.mjs"
  )
);

const WOKE_TOAST_TIMEOUT_MS = 5000;
// A menu left open past a preset's time must not store a tab that is
// already due; it comes back no sooner than this.
const MIN_SNOOZE_MS = 60 * 1000;

/**
 * Snoozing tabs in this window: the tab context menu, closing snoozed tabs
 * and reopening them in the space (and folder) they came from. The list of
 * snoozed tabs and the wake timer live in ZenTabSnoozeStore.
 */
class nsZenTabSnooze extends nsZenDOMOperatedFeature {
  /** True once this window can take reopened tabs in. */
  ready = false;

  #timeFormat = null;
  #weekdayFormat = null;
  // Tabs waiting for their snooze to be saved, so a second request for the
  // same tab doesn't store it twice.
  #snoozing = new WeakSet();

  init() {
    this.#insertContextMenu();
    // Popups and taskbar tabs have no spaces to put snoozed tabs back in.
    if (!this.isPrivateWindow && gZenWorkspaces.shouldHaveWorkspaces) {
      this.#markReady();
    }
  }

  get isPrivateWindow() {
    return PrivateBrowsingUtils.isWindowPrivate(window);
  }

  /**
   * Tabs saved for later can only be found again in the Library.
   *
   * @returns {boolean}
   */
  get canSaveForLater() {
    return Services.prefs.getBoolPref("zen.library.enabled", true);
  }

  async #markReady() {
    // Reopened tabs need the restored session and this window's spaces.
    await SessionStore.promiseAllWindowsRestored;
    await gZenWorkspaces.promiseInitialized;
    if (window.closed) {
      return;
    }
    this.ready = true;
    lazy.ZenTabSnoozeStore.windowReady();
  }

  /**
   * @param {MozTabbrowserTab} tab
   * @returns {boolean} Whether the tab can be closed now and reopened later.
   */
  canSnooze(tab) {
    return (
      !this.isPrivateWindow &&
      // Unsynced and popup windows can't show the snoozed tabs either.
      !gZenWorkspaces.privateWindowOrDisabled &&
      !!tab &&
      !tab.closing &&
      !this.#snoozing.has(tab) &&
      !tab.hasAttribute("zen-essential") &&
      !tab.hasAttribute("zen-empty-tab") &&
      !tab.hasAttribute("zen-glance-tab") &&
      lazy.ZenTabSnoozeModel.isSnoozableURL(this.#urlOf(tab))
    );
  }

  /**
   * The page a tab shows. A tab restored but not loaded yet reports
   * about:blank, so its address comes from the session instead.
   *
   * @param {MozTabbrowserTab} tab
   * @returns {string|undefined}
   */
  #urlOf(tab) {
    tab = this.#copyShowingPage(tab);
    const url = tab.linkedBrowser?.currentURI?.spec;
    if (url !== "about:blank" || !tab.hasAttribute("pending")) {
      return url;
    }
    try {
      const state = JSON.parse(SessionStore.getTabState(tab));
      return state.entries[state.index - 1]?.url ?? url;
    } catch {
      return url;
    }
  }

  /**
   * With window sync, a tab has a copy in each window, but only the window
   * showing it holds its page; the other copies have about:blank.
   *
   * @param {MozTabbrowserTab} tab
   * @returns {MozTabbrowserTab} The copy that holds the page, or the tab.
   */
  #copyShowingPage(tab) {
    if (tab._zenContentsVisible || !tab.id) {
      return tab;
    }
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const copy = win.closed ? null : win.document.getElementById(tab.id);
      if (copy?._zenContentsVisible) {
        return copy;
      }
    }
    return tab;
  }

  /**
   * Stores the tabs, then closes them. Tabs that cannot be snoozed are left
   * alone.
   *
   * @param {MozTabbrowserTab[]} tabs
   * @param {string} presetId - A preset from ZenTabSnoozeModel.snoozePresets().
   * @param {number|null} [wakeAt] - The time the menu showed for the preset,
   *   null for "save for later"; computed now when not given.
   */
  async snoozeTabs(tabs, presetId, wakeAt = undefined) {
    const now = Date.now();
    if (wakeAt === undefined) {
      wakeAt = lazy.ZenTabSnoozeModel.wakeTimeForPreset(
        presetId,
        new Date(now)
      );
      if (wakeAt === undefined) {
        // The preset isn't offered right now.
        return;
      }
    }
    if (wakeAt === null && !this.canSaveForLater) {
      return;
    }
    if (wakeAt !== null) {
      wakeAt = Math.max(wakeAt, now + MIN_SNOOZE_MS);
    }
    const requested = tabs.filter(tab => this.canSnooze(tab));
    if (!requested.length) {
      return;
    }
    for (const tab of requested) {
      this.#snoozing.add(tab);
    }
    let entries;
    try {
      // A page that asks before closing and is told to stay must neither
      // close nor be snoozed; ask before anything is saved.
      tabs = await this.#tabsAllowedToClose(requested);
      if (!tabs.length) {
        return;
      }
      entries = tabs.map(tab => this.#entryFor(tab, wakeAt, now));
      await lazy.ZenTabSnoozeStore.add(entries);
    } catch (error) {
      console.error("ZenTabSnooze: could not save snoozed tabs", error);
      gZenUIManager.showToast("zen-tab-snooze-failed-toast");
      return;
    } finally {
      for (const tab of requested) {
        this.#snoozing.delete(tab);
      }
    }
    // Snoozed tabs come back through the Library, not "Reopen Closed Tab".
    // Their beforeunload handlers already ran above.
    gBrowser.removeTabs(
      tabs.filter(tab => tab.isConnected && !tab.closing),
      {
        skipPermitUnload: true,
        skipSessionStore: true,
        closeWindowWithLastTab: false,
      }
    );
    gZenUIManager.showToast(
      wakeAt === null ? "zen-tab-snooze-saved-toast" : "zen-tab-snooze-toast",
      {
        l10nArgs: {
          count: entries.length,
          time: wakeAt === null ? "" : this.formatWakeTime(wakeAt, now),
        },
      }
    );
  }

  /**
   * Runs the beforeunload handlers of the tabs' pages the way Tabbrowser's
   * removeTabs() does: all at once without prompting, then one prompt at a
   * time for the pages that want to ask.
   *
   * @param {MozTabbrowserTab[]} tabs
   * @returns {Promise<MozTabbrowserTab[]>} The tabs that may close now.
   */
  async #tabsAllowedToClose(tabs) {
    const asking = tabs.filter(tab => {
      const browser = this.#copyShowingPage(tab).linkedBrowser;
      return (
        browser?.isRemoteBrowser &&
        browser.frameLoader &&
        browser.hasBeforeUnload
      );
    });
    // A handler that fails counts as a refusal, as in removeTabs().
    const ask = (tab, action) =>
      this.#copyShowingPage(tab)
        .linkedBrowser.asyncPermitUnload(action)
        .then(
          result => result.permitUnload,
          error => {
            console.error("ZenTabSnooze: beforeunload check failed", error);
            return false;
          }
        );
    const quiet = await Promise.all(asking.map(tab => ask(tab, "dontUnload")));
    const refused = new Set();
    for (const [index, tab] of asking.entries()) {
      if (!quiet[index] && !(await ask(tab))) {
        refused.add(tab);
      }
    }
    return tabs.filter(
      tab => !refused.has(tab) && tab.isConnected && !tab.closing
    );
  }

  #entryFor(tab, wakeAt, now) {
    // A tab in a split view sits in the split's group, inside the folder.
    const group = tab.group?.hasAttribute("split-view-group")
      ? tab.group.group
      : tab.group;
    const folder = group?.isZenFolder ? group : null;
    return {
      id: Services.uuid.generateUUID().toString().slice(1, -1),
      url: this.#urlOf(tab),
      title: tab.label,
      icon: gBrowser.getIcon(tab) || null,
      workspaceId: tab.getAttribute("zen-workspace-id") || null,
      // Live folders fill themselves from a feed; don't put tabs back there.
      folderId: folder && !folder.isLiveFolder ? folder.id : null,
      pinned: tab.pinned,
      userContextId: tab.userContextId,
      snoozedAt: now,
      wakeAt,
    };
  }

  /**
   * Reopens snoozed tabs in this window without loading them.
   *
   * @param {object[]} entries - Snoozed tabs from ZenTabSnoozeStore.
   * @param {object} [options]
   * @param {boolean} [options.select] - Select the first reopened tab instead
   *   of announcing the tabs with a toast.
   * @returns {string[]} The ids of the entries that were reopened.
   */
  restoreEntries(entries, { select = false } = {}) {
    const reopened = [];
    for (const entry of entries) {
      try {
        const tab = this.#restoreEntry(entry);
        if (tab) {
          reopened.push({
            id: entry.id,
            tab,
            title: entry.title || this.#hostOf(entry.url),
          });
        }
      } catch (error) {
        console.error("ZenTabSnooze: could not reopen", entry.url, error);
      }
    }
    if (!reopened.length) {
      return [];
    }
    if (select) {
      gBrowser.selectedTab = reopened[0].tab;
    } else {
      gZenUIManager.showToast("zen-tab-snooze-woke-toast", {
        l10nArgs: {
          count: reopened.length,
          title: reopened[0].title.slice(0, 60),
        },
        timeout: WOKE_TOAST_TIMEOUT_MS,
      });
    }
    return reopened.map(item => item.id);
  }

  #hostOf(url) {
    try {
      return new URL(url).host || url;
    } catch {
      return url;
    }
  }

  #restoreEntry(entry) {
    const userContextId =
      entry.userContextId &&
      lazy.ContextualIdentityService.getPublicIdentityFromId(
        entry.userContextId
      )
        ? entry.userContextId
        : 0;
    const tab = gBrowser.addTrustedTab(entry.url, {
      createLazyBrowser: true,
      lazyTabTitle: entry.title || undefined,
      inBackground: true,
      skipAnimation: true,
      skipRoute: true,
      userContextId,
    });
    if (!tab) {
      return null;
    }
    try {
      this.#placeRestoredTab(tab, entry);
    } catch (error) {
      // The tab exists, so it counts as reopened; it just stays where
      // it was opened instead of being reopened again on the next try.
      console.error("ZenTabSnooze: could not place", entry.url, error);
    }
    return tab;
  }

  #placeRestoredTab(tab, entry) {
    if (entry.title) {
      // Zen ignores label changes for a tab whose window sync state isn't
      // set up yet, which left woken tabs called "New Tab".
      // setInitialTabTitle() doesn't pass Zen's override flag on, so set the
      // label directly, as ZenSpacesSyncApplier and the tab renamer do.
      gBrowser._setTabLabel(tab, entry.title, {
        isContentTitle: true,
        _zenChangeLabelFlag: true,
      });
    }
    if (entry.icon) {
      gBrowser.setIcon(tab, entry.icon);
    }
    let spaceId = null;
    if (gZenWorkspaces.workspaceEnabled) {
      // A deleted space falls back to the one in use.
      spaceId = gZenWorkspaces.getWorkspaceFromId(entry.workspaceId)
        ? entry.workspaceId
        : gZenWorkspaces.activeWorkspace;
      // An unloaded tab only gets a space once its browser is inserted, and
      // moveTabToWorkspace() leaves the attribute alone for a tab already in
      // that space's container, so set it here.
      tab.setAttribute("zen-workspace-id", spaceId);
    }
    if (entry.pinned) {
      gBrowser.pinTab(tab);
    }
    if (spaceId) {
      gZenWorkspaces.moveTabToWorkspace(tab, spaceId);
      const folder = entry.folderId
        ? document.getElementById(entry.folderId)
        : null;
      if (
        folder?.isZenFolder &&
        !folder.isLiveFolder &&
        folder.getAttribute("zen-workspace-id") === spaceId
      ) {
        folder.addTabs([tab]);
      }
    }
  }

  /** Opens the Library on the list of snoozed tabs. */
  showSnoozedTabs() {
    const { ZenLibrary } = ChromeUtils.importESModule(
      "moz-src:///zen/library/ZenLibrary.mjs",
      { global: "current" }
    );
    ZenLibrary.toggle("snoozed");
  }

  /**
   * Formats a wake time: only the time when it is today, otherwise with the
   * weekday, or with the date when it is more than six days away.
   *
   * @param {number} wakeAt
   * @param {number} [now]
   * @returns {string}
   */
  formatWakeTime(wakeAt, now = Date.now()) {
    const wake = new Date(wakeAt);
    // Firefox applies the system's 12/24-hour setting only to timeStyle and
    // dateStyle, so every time uses timeStyle; hour/minute options showed
    // "Wed 9:00 AM" next to "21:35".
    this.#timeFormat ??= new Services.intl.DateTimeFormat(undefined, {
      timeStyle: "short",
    });
    if (wake.toDateString() === new Date(now).toDateString()) {
      return this.#timeFormat.format(wake);
    }
    if (wakeAt - now < 6 * 24 * 60 * 60 * 1000) {
      this.#weekdayFormat ??= new Services.intl.DateTimeFormat(undefined, {
        weekday: "short",
      });
      return `${this.#weekdayFormat.format(wake)} ${this.#timeFormat.format(wake)}`;
    }
    return new Services.intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(wake);
  }

  // Tab context menu

  #insertContextMenu() {
    const fragment = window.MozXULElement.parseXULToFragment(`
      <menu id="context_zenSnoozeTab" data-lazy-l10n-id="tab-context-zen-snooze">
        <menupopup id="context_zenSnoozeTabPopup"/>
      </menu>
    `);
    const menu = fragment.firstElementChild;
    const closeItem = document.getElementById("context_closeTab");
    if (closeItem) {
      closeItem.before(fragment);
    } else {
      document.getElementById("tabContextMenu").appendChild(fragment);
    }
    document
      .getElementById("tabContextMenu")
      .addEventListener("popupshowing", event => {
        if (event.target.id === "tabContextMenu") {
          if (this.#contextTabs().some(tab => this.canSnooze(tab))) {
            menu.removeAttribute("disabled");
          } else {
            menu.setAttribute("disabled", "true");
          }
        }
      });
    const popup = document.getElementById("context_zenSnoozeTabPopup");
    popup.addEventListener("popupshowing", () => this.#fillPresetMenu(popup));
    popup.addEventListener("command", event => {
      const { preset, wakeAt } = event.target.dataset;
      if (preset) {
        this.snoozeTabs(
          this.#contextTabs(),
          preset,
          wakeAt ? Number(wakeAt) : null
        );
      }
    });
  }

  /**
   * The tabs the open tab context menu is for. Our popupshowing listener is
   * added before Firefox's, so TabContextMenu.contextTab is still the tab of
   * the previous menu then; find the tab the way updateContextMenu() does.
   *
   * @returns {MozTabbrowserTab[]}
   */
  #contextTabs() {
    const trigger = document.getElementById("tabContextMenu").triggerNode;
    const contextTab =
      trigger?.tab || trigger?.closest?.("tab") || gBrowser.selectedTab;
    if (!contextTab) {
      return [];
    }
    return contextTab.multiselected ? gBrowser.selectedTabs : [contextTab];
  }

  #fillPresetMenu(popup) {
    const now = Date.now();
    const items = [];
    for (const preset of lazy.ZenTabSnoozeModel.snoozePresets(new Date(now))) {
      if (preset.wakeAt === null && !this.canSaveForLater) {
        continue;
      }
      if (preset.wakeAt === null) {
        items.push(document.createXULElement("menuseparator"));
      }
      const item = document.createXULElement("menuitem");
      item.dataset.preset = preset.id;
      // Snooze until the time the label shows, even if the menu stays open
      // past a preset's cut-off.
      item.dataset.wakeAt = preset.wakeAt ?? "";
      document.l10n.setAttributes(
        item,
        `tab-context-zen-snooze-${preset.id}`,
        preset.wakeAt === null
          ? {}
          : { time: this.formatWakeTime(preset.wakeAt, now) }
      );
      items.push(item);
    }
    popup.replaceChildren(...items);
  }
}

window.gZenTabSnooze = new nsZenTabSnooze();
