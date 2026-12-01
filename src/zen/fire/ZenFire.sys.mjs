/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Fire button: one deliberate action that burns browsing data, except for
// sites the user marked "fireproof". Fireproof sites keep their cookies and
// site data, so their logins survive.
//
// A fireproof mark is a "zen-fireproof" permission on https://<site>, where
// <site> is the base domain ("example.co.uk" for "mail.example.co.uk"). Using
// the permission manager keeps the mark local, per site, and out of the
// clearing below, which never clears permissions.

// No static imports, so the node tests can load this module with stubs.
const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrincipalsCollector: "resource://gre/modules/PrincipalsCollector.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore:
    "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

export const FIREPROOF_PERMISSION = "zen-fireproof";
export const FIREPROOF_CHANGED_TOPIC = "zen-fireproof-changed";
export const BURNED_TOPIC = "zen-fire-burned";

/**
 * What a burn clears for every site that is not fireproof. Each of these
 * clears by site. Left out on purpose: permissions (they hold the fireproof
 * marks), passwords, bookmarks, downloads, form history, site settings, and
 * CLEAR_AUTH_TOKENS/CLEAR_AUTH_CACHE, which can only clear every site at once
 * and would sign fireproof sites out too.
 *
 * @returns {number}
 */
function siteDataFlags() {
  const flags = Ci.nsIClearDataService;
  return (
    flags.CLEAR_COOKIES |
    // IndexedDB, localStorage, Cache API, service workers, push subscriptions
    flags.CLEAR_DOM_STORAGES |
    // History, recently closed tabs and windows, sessionStorage
    flags.CLEAR_HISTORY |
    flags.CLEAR_EME |
    flags.CLEAR_CREDENTIAL_MANAGER_STATE |
    flags.CLEAR_MESSAGING_LAYER_SECURITY_STATE |
    flags.CLEAR_TLS_TOKEN_CACHE |
    flags.CLEAR_FINGERPRINTING_PROTECTION_STATE |
    flags.CLEAR_BOUNCE_TRACKING_PROTECTION_STATE
  );
}

/**
 * Cleared once for everyone. Caches hold no logins, so fireproof sites only
 * have to download their files again. Media device ids can't be cleared per
 * site.
 *
 * @returns {number}
 */
function globalDataFlags() {
  const flags = Ci.nsIClearDataService;
  return flags.CLEAR_ALL_CACHES | flags.CLEAR_MEDIA_DEVICES;
}

// The burn never touches private browsing data.
const NOT_PRIVATE = { privateBrowsingId: 0 };

/**
 * @param {string} host
 * @returns {string|null} The site (base domain) of a host
 */
function siteForHost(host) {
  if (!host) {
    return null;
  }
  try {
    return Services.eTLD.getSchemelessSiteFromHost(host);
  } catch {
    return null;
  }
}

/**
 * @param {nsIURI} uri
 * @returns {string|null} The site of a web page, or null for anything else
 */
function siteForURI(uri) {
  if (!uri || !(uri.schemeIs("http") || uri.schemeIs("https"))) {
    return null;
  }
  return siteForHost(uri.host);
}

/**
 * What a burn does to one tab.
 *
 * - Tabs of fireproof sites and tabs without a web page stay as they are.
 * - Pinned tabs and Essentials stay, because the user placed them, but are
 *   unloaded so the page can't write its data back.
 * - Every other tab of a site that isn't fireproof is closed.
 *
 * @param {object} tab
 * @param {string|null} tab.site
 * @param {boolean} tab.pinned - Pinned or Essential
 * @param {boolean} tab.empty - Zen's placeholder tab
 * @param {Set<string>} fireproofSites
 * @returns {"keep"|"unload"|"close"}
 */
export function tabBurnAction({ site, pinned, empty }, fireproofSites) {
  if (empty || !site || fireproofSites.has(site)) {
    return "keep";
  }
  return pinned ? "unload" : "close";
}

class nsZenFire {
  #burning = false;

  /**
   * @param {string} site
   * @returns {nsIPrincipal}
   */
  #principalForSite(site) {
    return Services.scriptSecurityManager.createContentPrincipalFromOrigin(
      "https://" + site
    );
  }

  /**
   * @param {nsIURI} uri
   * @returns {string|null} The site the Fire button would treat this page as
   */
  siteForURI(uri) {
    return siteForURI(uri);
  }

  /**
   * @param {Window} window
   * @returns {string|null} The site of the window's current page, if it can
   *   be marked fireproof. Private windows can't: their marks would outlive
   *   the private session.
   */
  fireproofableSite(window) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(window)) {
      return null;
    }
    return siteForURI(window.gBrowser.currentURI);
  }

  /**
   * @param {string} site
   * @returns {boolean}
   */
  isFireproof(site) {
    if (!site) {
      return false;
    }
    return (
      Services.perms.testExactPermissionFromPrincipal(
        this.#principalForSite(site),
        FIREPROOF_PERMISSION
      ) === Services.perms.ALLOW_ACTION
    );
  }

  /**
   * @param {string} site
   * @param {boolean} fireproof
   */
  setFireproof(site, fireproof) {
    if (!site) {
      return;
    }
    const principal = this.#principalForSite(site);
    if (fireproof) {
      Services.perms.addFromPrincipal(
        principal,
        FIREPROOF_PERMISSION,
        Services.perms.ALLOW_ACTION,
        Services.perms.EXPIRE_NEVER
      );
    } else {
      Services.perms.removeFromPrincipal(principal, FIREPROOF_PERMISSION);
    }
    Services.obs.notifyObservers(null, FIREPROOF_CHANGED_TOPIC, site);
  }

  /**
   * @returns {Set<string>} Every fireproof site
   */
  fireproofSites() {
    const sites = new Set();
    for (const permission of Services.perms.getAllByTypes([
      FIREPROOF_PERMISSION,
    ])) {
      if (permission.capability === Services.perms.ALLOW_ACTION) {
        sites.add(permission.principal.host);
      }
    }
    return sites;
  }

  /**
   * @returns {Window[]} Normal browser windows; private ones are never touched
   */
  #windows() {
    const windows = [];
    for (const window of Services.wm.getEnumerator("navigator:browser")) {
      if (
        !window.closed &&
        window.gBrowser &&
        !lazy.PrivateBrowsingUtils.isWindowPrivate(window)
      ) {
        windows.push(window);
      }
    }
    return windows;
  }

  /**
   * An unloaded tab has no live page, so its address comes from its saved
   * session entry.
   *
   * @param {MozTabbrowserTab} tab
   * @returns {nsIURI|null}
   */
  #tabURI(tab) {
    const uri = tab.linkedBrowser?.currentURI;
    if (uri?.spec !== "about:blank" || !tab.hasAttribute("pending")) {
      return uri ?? null;
    }
    try {
      const state = JSON.parse(lazy.SessionStore.getTabState(tab));
      const entries = state.entries || [];
      const entry = entries[(state.index || entries.length) - 1];
      return entry?.url ? Services.io.newURI(entry.url) : uri;
    } catch {
      return uri;
    }
  }

  /**
   * @param {MozTabbrowserTab} tab
   * @returns {{site: string|null, pinned: boolean, empty: boolean}}
   */
  #describeTab(tab) {
    return {
      site: siteForURI(this.#tabURI(tab)),
      pinned: tab.pinned || tab.hasAttribute("zen-essential"),
      empty: tab.hasAttribute("zen-empty-tab"),
    };
  }

  /**
   * @param {Window} window
   * @param {Set<string>} fireproofSites
   * @returns {{close: MozTabbrowserTab[], unload: MozTabbrowserTab[]}}
   */
  #tabsToBurn(window, fireproofSites) {
    const close = [];
    const unload = [];
    for (const tab of window.gBrowser.tabs) {
      if (tab.closing) {
        continue;
      }
      const action = tabBurnAction(this.#describeTab(tab), fireproofSites);
      if (action === "close") {
        close.push(tab);
      } else if (action === "unload" && !tab.hasAttribute("pending")) {
        unload.push(tab);
      }
    }
    return { close, unload };
  }

  /**
   * Counts for the confirmation.
   *
   * @returns {{closeCount: number, unloadCount: number}}
   */
  previewTabs() {
    const fireproofSites = this.fireproofSites();
    let closeCount = 0;
    let unloadCount = 0;
    for (const window of this.#windows()) {
      const { close, unload } = this.#tabsToBurn(window, fireproofSites);
      closeCount += close.length;
      unloadCount += unload.length;
    }
    return { closeCount, unloadCount };
  }

  /**
   * @returns {Promise<string[]>} Sites of every http(s) page in history
   */
  async #historySites() {
    const db = await lazy.PlacesUtils.promiseDBConnection();
    const rows = await db.execute(
      "SELECT prefix, host FROM moz_origins WHERE prefix LIKE 'http%'"
    );
    return rows.map(row => {
      try {
        // The host may carry a port, so let a URI take it apart.
        return siteForURI(
          Services.io.newURI(
            row.getResultByName("prefix") + row.getResultByName("host")
          )
        );
      } catch {
        return null;
      }
    });
  }

  /**
   * Every site with cookies, site storage, service workers or history.
   * Partitioned data (a site embedded in another one) counts for both: the
   * embedded site, and the top-level site it is kept under.
   *
   * @returns {Promise<Set<string>>}
   */
  async #sitesWithData() {
    const sites = new Set();
    const principals = await new lazy.PrincipalsCollector().getAllPrincipals();
    for (const principal of principals) {
      if (
        principal.privateBrowsingId ||
        !(principal.schemeIs("http") || principal.schemeIs("https"))
      ) {
        continue;
      }
      sites.add(siteForHost(principal.host));
      const { partitionKey } = principal.originAttributes;
      if (partitionKey) {
        try {
          sites.add(ChromeUtils.getBaseDomainFromPartitionKey(partitionKey));
        } catch {
          // Not a partition key this build understands; the embedded site's
          // own entry above still clears it.
        }
      }
    }
    for (const site of await this.#historySites()) {
      sites.add(site);
    }
    sites.delete(null);
    sites.delete("");
    return sites;
  }

  /**
   * @param {string} site
   * @returns {Promise<number>} The flags that failed to clear, or 0
   */
  #clearSite(site) {
    return new Promise(resolve => {
      try {
        Services.clearData.deleteDataFromSite(
          site,
          NOT_PRIVATE,
          true /* user request */,
          siteDataFlags(),
          resolve
        );
      } catch (error) {
        console.error(`ZenFire: could not clear ${site}`, error);
        resolve(siteDataFlags());
      }
    });
  }

  /**
   * @returns {Promise<number>} The flags that failed to clear, or 0
   */
  #clearGlobalData() {
    return new Promise(resolve => {
      Services.clearData.deleteData(globalDataFlags(), resolve);
    });
  }

  /**
   * Burns browsing data without asking. Use `confirmAndBurn` from the UI.
   *
   * @returns {Promise<{closedTabs: number, unloadedTabs: number, clearedSites: string[], failedSites: string[]}|null>}
   *   What was burned, or null if a burn was already running
   */
  async burn() {
    if (this.#burning) {
      return null;
    }
    this.#burning = true;
    try {
      const fireproofSites = this.fireproofSites();

      // Close and unload tabs first, so no live page writes its data back
      // after it is cleared.
      let closedTabs = 0;
      let unloadedTabs = 0;
      const closedSites = new Set();
      for (const window of this.#windows()) {
        // Window sync may already be closing copies of tabs closed in an
        // earlier window, which `#tabsToBurn` skips.
        const { close, unload } = this.#tabsToBurn(window, fireproofSites);
        if (close.length) {
          for (const tab of close) {
            closedSites.add(this.#describeTab(tab).site);
          }
          window.gBrowser.removeTabs(close, {
            animate: false,
            // The user confirmed closing these tabs. Not recording them keeps
            // them out of "Reopen closed tab".
            skipPermitUnload: true,
            skipSessionStore: true,
            // Keep folders and groups; only their burned tabs go.
            skipGroupCheck: true,
            closeWindowWithLastTab: false,
          });
          closedTabs += close.length;
        }
        if (unload.length) {
          await window.gBrowser.explicitUnloadTabs(unload);
          unloadedTabs += unload.length;
        }
      }

      const sites = await this.#sitesWithData();
      for (const site of closedSites) {
        sites.add(site);
      }
      const clearedSites = [...sites]
        .filter(site => site && !fireproofSites.has(site))
        .sort();

      const failedSites = [];
      await Promise.all(
        clearedSites.map(async site => {
          const failedFlags = await this.#clearSite(site);
          if (failedFlags) {
            failedSites.push(site);
          }
        })
      );
      const globalFailedFlags = await this.#clearGlobalData();
      if (failedSites.length || globalFailedFlags) {
        console.error(
          "ZenFire: some data could not be cleared",
          failedSites,
          globalFailedFlags
        );
      }

      const result = { closedTabs, unloadedTabs, clearedSites, failedSites };
      Services.obs.notifyObservers(null, BURNED_TOPIC);
      return result;
    } finally {
      this.#burning = false;
    }
  }

  /**
   * Asks once, stating what is cleared and what is kept, then burns.
   * Cancel is the default button.
   *
   * @param {Window} window - The window to ask in
   * @returns {Promise<boolean>} Whether a burn ran
   */
  async confirmAndBurn(window) {
    if (this.#burning) {
      return false;
    }
    const fireproofSites = [...this.fireproofSites()].sort();
    const { closeCount, unloadCount } = this.previewTabs();
    const siteList = new Intl.ListFormat(Services.locale.appLocalesAsBCP47, {
      type: "conjunction",
    }).format(fireproofSites);

    const [title, message, accept] = await window.document.l10n.formatValues([
      "zen-fire-confirm-title",
      {
        id: "zen-fire-confirm-message",
        args: {
          closeCount,
          unloadCount,
          fireproofCount: fireproofSites.length,
          fireproofSites: siteList,
        },
      },
      "zen-fire-confirm-accept",
    ]);
    const prompt = Services.prompt;
    const flags =
      prompt.BUTTON_POS_0 * prompt.BUTTON_TITLE_IS_STRING +
      prompt.BUTTON_POS_1 * prompt.BUTTON_TITLE_CANCEL +
      prompt.BUTTON_POS_1_DEFAULT;
    const pressed = prompt.confirmEx(
      window,
      title,
      message,
      flags,
      accept,
      null,
      null,
      null,
      {}
    );
    if (pressed !== 0) {
      return false;
    }

    const result = await this.burn();
    if (!result) {
      return false;
    }
    if (!window.closed) {
      window.gZenUIManager?.showToast(
        result.failedSites.length
          ? "zen-fire-burned-partly-toast"
          : "zen-fire-burned-toast",
        { l10nArgs: { siteCount: result.clearedSites.length } }
      );
    }
    return true;
  }
}

export const ZenFire = new nsZenFire();

/**
 * The customizable "Burn browsing data" toolbar button. It starts in the
 * Customize palette, not on a toolbar.
 */
export const ZenFireWidget = {
  id: "zen-fire-button",
  l10nId: "zen-fire-button",
  onCommand(event) {
    ZenFire.confirmAndBurn(event.target.ownerGlobal);
  },
};
