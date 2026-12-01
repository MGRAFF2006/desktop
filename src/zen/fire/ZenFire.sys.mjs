/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Fire button: one deliberate action that burns browsing data, except for
// sites the user marked "fireproof". Fireproof sites keep their own cookies,
// site data and history. That protects only the site itself: data of other
// sites embedded in it, and a separate sign-in site it relies on (such as a
// Microsoft or Google login page), are burned unless they are fireproof too.
//
// A fireproof mark is a "zen-fireproof" permission on https://<site>, where
// <site> is the base domain ("example.co.uk" for "mail.example.co.uk"). Using
// the permission manager keeps the mark local, per site, and out of the
// clearing below, which never clears permissions.
//
// A burn, in order:
// 1. lists the sites with data and the history, before anything changes,
// 2. closes or unloads the tabs of burned sites in normal windows,
// 3. clears cookies and site storage of each burned site that has any, and
//    HSTS and similar per-site state of burned sites known only from history,
// 4. removes the history of burned sites, 250 pages per Places call,
// 5. forgets recently closed tabs, and whole recently closed windows, that
//    visited a burned site,
// 6. clears caches.
// Private windows' tabs, cookies and site storage are left alone. The cache
// clear covers private windows too, and Firefox's HSTS, EME, reports and
// credential-manager cleaners ignore the non-private pattern, so a burned
// site's private HSTS entry, for example, is reset as well.

// No static imports, so the node tests can load this module with stubs.
const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrincipalsCollector: "resource://gre/modules/PrincipalsCollector.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  CustomizableUI:
    "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
  SessionStore:
    "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  TabStateCache:
    "moz-src:///browser/components/sessionstore/TabStateCache.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const FIREPROOF_PERMISSION = "zen-fireproof";
const FIRE_BUTTON_ID = "zen-fire-button";
const FIRE_BUTTON_L10N_ID = "zen-fire-button";
const FIRE_BUTTON_BURNING_L10N_ID = "zen-fire-button-burning";

/**
 * Labels a Fire button node for the current state; while a burn runs, its
 * label and tooltip say so, which also tells why it is disabled.
 *
 * @param {Element} node
 * @param {boolean} burning
 */
function labelFireButton(node, burning) {
  node.ownerDocument.l10n.setAttributes(
    node,
    burning ? FIRE_BUTTON_BURNING_L10N_ID : FIRE_BUTTON_L10N_ID
  );
}

// Glance closes its tabs after an animation, so closing a tab waits at most
// this long before clearing data anyway. Unloading has no such limit: it may
// wait for the user to answer a "leave page?" prompt.
const TAB_CLOSE_TIMEOUT_MS = 2000;

/**
 * Unloads a tab and waits until it is done, or until its window closes:
 * Firefox's permit-unload promise never settles once its window has closed.
 * There is no time limit, because the unload may be waiting for the user's
 * answer to a "leave page?" prompt.
 *
 * @param {Window} window
 * @param {MozTabbrowserTab} tab
 * @returns {Promise<void>}
 */
function unloadTab(window, tab) {
  return new Promise((resolve, reject) => {
    const onWindowUnload = () => resolve();
    window.addEventListener("unload", onWindowUnload, { once: true });
    window.gBrowser
      .explicitUnloadTabs([tab])
      .then(resolve, reject)
      .finally(() => window.removeEventListener("unload", onWindowUnload));
  });
}

// The confirmation names at most this many fireproof sites.
const MAX_LISTED_SITES = 5;

// Sites are cleared this many at a time, with a turn of the event loop in
// between. Most cleaners do their work synchronously and resolve right away,
// so without the yield the batches can chain into one long task; with it,
// input and painting run between batches.
const CLEAR_BATCH_SIZE = 10;

// Sites with cookies or storage take the full set of cleaners, which costs a
// few milliseconds per site, so they go in smaller batches.
const FULL_CLEAR_BATCH_SIZE = 4;

// Tabs close this many at a time, and unload one at a time, with a yield in
// between: each closed or unloaded tab tears down a browser and relayouts the
// tab strip.
const TAB_CLOSE_BATCH_SIZE = 4;

// Reading history yields after this many rows.
const HISTORY_ROWS_PER_TURN = 500;

// History is removed this many pages per Places call, with a turn of the
// event loop in between. One call for thousands of pages notifies every
// "page-removed" listener in one go and can freeze the browser.
const HISTORY_CHUNK_SIZE = 250;

/**
 * @returns {Promise<void>} Resolves after pending input and painting ran
 */
function yieldToEventLoop() {
  return new Promise(resolve => Services.tm.dispatchToMainThread(resolve));
}

/**
 * Cleared for each burned site that has cookies or site storage. Each of these
 * clears by site and honours the non-private pattern below. Left out on
 * purpose: permissions (they hold the fireproof marks), passwords, bookmarks,
 * downloads, form history, site settings, and CLEAR_AUTH_TOKENS and
 * CLEAR_AUTH_CACHE, which can only clear every site at once and would sign
 * fireproof sites out too. History is handled separately, because its
 * per-site cleaner also touches private windows.
 *
 * @returns {number}
 */
function siteDataFlags() {
  const flags = Ci.nsIClearDataService;
  return (
    flags.CLEAR_COOKIES |
    // IndexedDB, localStorage, sessionStorage, Cache API, service workers,
    // push subscriptions
    flags.CLEAR_DOM_STORAGES |
    flags.CLEAR_HSTS |
    flags.CLEAR_EME |
    flags.CLEAR_CREDENTIAL_MANAGER_STATE |
    flags.CLEAR_MESSAGING_LAYER_SECURITY_STATE |
    flags.CLEAR_TLS_TOKEN_CACHE |
    flags.CLEAR_FINGERPRINTING_PROTECTION_STATE |
    flags.CLEAR_BOUNCE_TRACKING_PROTECTION_STATE
  );
}

/**
 * Cleared for each burned site that is known only from history. A visit can
 * leave this state behind without any cookie or storage, and HSTS in
 * particular can reveal past visits. These cleaners are cheap per site; the
 * cookie and storage cleaners walk every cookie or origin and would scale
 * poorly over hundreds of history sites. EME is left out because its cleaner
 * walks plugin storage on disk.
 *
 * @returns {number}
 */
function historySiteFlags() {
  const flags = Ci.nsIClearDataService;
  return (
    flags.CLEAR_HSTS |
    flags.CLEAR_TLS_TOKEN_CACHE |
    flags.CLEAR_CREDENTIAL_MANAGER_STATE |
    flags.CLEAR_MESSAGING_LAYER_SECURITY_STATE |
    flags.CLEAR_FINGERPRINTING_PROTECTION_STATE |
    flags.CLEAR_BOUNCE_TRACKING_PROTECTION_STATE
  );
}

/**
 * Cleared once for every site. Caches hold no logins, so fireproof sites only
 * download their files again. Media device ids can't be cleared per site.
 * HSTS is not here: dropping it for every site would weaken fireproof ones.
 *
 * @returns {number}
 */
function cacheFlags() {
  const flags = Ci.nsIClearDataService;
  return (
    flags.CLEAR_NETWORK_CACHE |
    flags.CLEAR_IMAGE_CACHE |
    flags.CLEAR_JS_CACHE |
    flags.CLEAR_CSS_CACHE |
    flags.CLEAR_PREFLIGHT_CACHE |
    flags.CLEAR_MEDIA_DEVICES
  );
}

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
 * @param {string} spec
 * @returns {string|null} The site of a URL, or null for anything else
 */
function siteForSpec(spec) {
  try {
    return siteForURI(Services.io.newURI(spec));
  } catch {
    return null;
  }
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

/**
 * Firefox clears a site's cookies and HSTS by label suffix, ignoring the
 * public suffix list. So clearing "localhost", "github.io" or
 * "s3.amazonaws.com" by site would also clear a fireproof "app.localhost",
 * "me.github.io" or "bucket.s3.amazonaws.com". Such sites are cleared by
 * their exact hosts instead.
 *
 * @param {string} site
 * @param {Set<string>} fireproofSites
 * @returns {boolean} Whether a fireproof site is a subdomain of `site`
 */
export function hasFireproofSubdomain(site, fireproofSites) {
  for (const fireproof of fireproofSites) {
    if (fireproof.endsWith("." + site)) {
      return true;
    }
  }
  return false;
}

class nsZenFire {
  #burning = false;

  /**
   * @returns {boolean} Whether a burn is running
   */
  get isBurning() {
    return this.#burning;
  }

  #watchingFireButtons = false;

  /**
   * CustomizableUI reuses an existing button node when the button is placed
   * or moved, so its onCreated doesn't run again. Every time a Fire button
   * is inserted somewhere, its label is set from the current burning state.
   */
  #watchFireButtons() {
    if (this.#watchingFireButtons) {
      return;
    }
    try {
      lazy.CustomizableUI.addListener({
        onWidgetAfterDOMChange: (node, nextNode, container, isRemoval) => {
          if (isRemoval || node?.id !== FIRE_BUTTON_ID) {
            return;
          }
          try {
            labelFireButton(node, this.#burning);
          } catch (error) {
            console.error("ZenFire: could not relabel a Fire button", error);
          }
        },
      });
      this.#watchingFireButtons = true;
    } catch (error) {
      console.error("ZenFire: could not watch the Fire button", error);
    }
  }

  /**
   * Shows the burning state: the Fire button is disabled in every window,
   * and the command palette hides "Burn Browsing Data" (see isBurning).
   *
   * @param {boolean} burning
   */
  #setBurning(burning) {
    this.#burning = burning;
    this.#watchFireButtons();
    let widget = null;
    try {
      widget = lazy.CustomizableUI.getWidget(FIRE_BUTTON_ID);
      if (widget) {
        widget.disabled = burning;
      }
    } catch (error) {
      console.error("ZenFire: could not update the Fire button", error);
    }
    // CustomizableUI lists no instances while the button sits in the
    // Customize palette, and a button can move there or back mid-burn, so
    // every window's button is relabelled wherever it is: the window's own
    // node for the widget, on a toolbar, in a panel or in the palette.
    for (const window of Services.wm.getEnumerator("navigator:browser")) {
      try {
        const node =
          widget?.forWindow?.(window)?.node ||
          window.document.getElementById(FIRE_BUTTON_ID) ||
          window.gNavToolbox?.palette?.querySelector(`#${FIRE_BUTTON_ID}`);
        if (node) {
          labelFireButton(node, burning);
        }
      } catch (error) {
        console.error("ZenFire: could not relabel a Fire button", error);
      }
    }
  }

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
        // The host of https://[::1] is "::1"; normalise it like page sites.
        sites.add(siteForHost(permission.principal.host));
      }
    }
    sites.delete(null);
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
   * @returns {{close: MozTabbrowserTab[], unload: MozTabbrowserTab[], kept: MozTabbrowserTab[]}}
   *   `kept` are the tabs of burned sites that stay, already unloaded or not
   */
  #tabsToBurn(window, fireproofSites) {
    const close = [];
    const unload = [];
    const kept = [];
    for (const tab of window.gBrowser.tabs) {
      if (tab.closing) {
        continue;
      }
      const action = tabBurnAction(this.#describeTab(tab), fireproofSites);
      if (action === "close") {
        close.push(tab);
      } else if (action === "unload") {
        kept.push(tab);
        if (!tab.hasAttribute("pending")) {
          unload.push(tab);
        }
      }
    }
    return { close, unload, kept };
  }

  /**
   * SessionStore keeps an unloaded tab's sessionStorage, keyed by origin, and
   * restores it when the tab is selected again. That would bring back the
   * sign-in tokens some apps keep there, so the burned sites' part is
   * forgotten.
   *
   * @param {MozTabbrowserTab[]} tabs
   * @param {function(string): boolean} isBurned
   */
  #forgetSessionStorage(tabs, isBurned) {
    for (const tab of tabs) {
      const key = tab.linkedBrowser?.permanentKey;
      const storage = key && lazy.TabStateCache.get(key)?.storage;
      if (!storage) {
        continue;
      }
      const change = {};
      for (const origin of Object.keys(storage)) {
        // An origin may carry origin attributes after "^".
        if (isBurned(siteForSpec(origin.split("^")[0]))) {
          change[origin] = null;
        }
      }
      if (Object.keys(change).length) {
        lazy.TabStateCache.update(key, { storagechange: change });
      }
    }
  }

  /**
   * Window sync keeps a copy of a tab in every window under the same id, so
   * tabs are counted by id.
   *
   * @param {MozTabbrowserTab} tab
   * @returns {string|MozTabbrowserTab}
   */
  #tabKey(tab) {
    return tab.id || tab;
  }

  /**
   * Counts for the confirmation.
   *
   * @returns {{closeCount: number, unloadCount: number}}
   */
  previewTabs() {
    const fireproofSites = this.fireproofSites();
    const close = new Set();
    const unload = new Set();
    for (const window of this.#windows()) {
      const tabs = this.#tabsToBurn(window, fireproofSites);
      tabs.close.forEach(tab => close.add(this.#tabKey(tab)));
      tabs.unload.forEach(tab => unload.add(this.#tabKey(tab)));
    }
    return { closeCount: close.size, unloadCount: unload.size };
  }

  /**
   * Closes tabs and waits until each has started closing, or until the
   * timeout. A closing page's unload handlers and in-flight requests (such
   * as a beacon whose response sets a cookie) can still land after the
   * clear; that gap is accepted.
   *
   * @param {Window} window
   * @param {MozTabbrowserTab[]} tabs
   * @returns {Promise<MozTabbrowserTab[]>} The tabs that closed
   */
  #closeTabs(window, tabs) {
    const closing = tabs.map(
      tab =>
        new Promise(resolve => {
          tab.addEventListener("TabClose", () => resolve(tab), { once: true });
          // A module timer, not the window's: closing the window cancels
          // its timers, and the tab's TabClose may then never come.
          lazy.setTimeout(() => resolve(null), TAB_CLOSE_TIMEOUT_MS);
        })
    );
    window.gBrowser.removeTabs(tabs, {
      animate: false,
      // The user confirmed closing these tabs. Not recording them keeps them
      // out of "Reopen closed tab".
      skipPermitUnload: true,
      skipSessionStore: true,
      // Keep folders and groups; only their burned tabs go.
      skipGroupCheck: true,
      closeWindowWithLastTab: false,
    });
    return Promise.all(closing).then(closed => closed.filter(Boolean));
  }

  /**
   * @param {Set<string>} fireproofSites
   * @returns {Promise<{closedTabs: number, unloadedTabs: number, closedSites: Set<string>, keptTabs: MozTabbrowserTab[], keptSites: Set<string>, failed: boolean}>}
   */
  async #burnTabs(fireproofSites) {
    const closed = new Set();
    const unloaded = new Set();
    const closedSites = new Set();
    const keptTabs = [];
    const keptSites = new Set();
    let failed = false;
    // Choose the tabs of every window, and take their sites, before the first
    // wait: a window closed later, or a tab unloaded or closed by the user
    // meanwhile, may no longer say which site it showed.
    const plans = this.#windows().map(window => {
      const plan = this.#tabsToBurn(window, fireproofSites);
      keptTabs.push(...plan.kept);
      for (const tab of plan.kept) {
        keptSites.add(this.#describeTab(tab).site);
      }
      for (const tab of plan.close) {
        closedSites.add(this.#describeTab(tab).site);
      }
      return { window, ...plan };
    });
    for (const { window, close, unload } of plans) {
      // A window closed meanwhile took its tabs with it; their synced copies
      // in other windows are handled there.
      if (window.closed) {
        continue;
      }
      try {
        // Close and unload the selected tab last. Doing it earlier would
        // move the selection to another tab that is about to close (and
        // load it) or to be unloaded.
        const selected = window.gBrowser.selectedTab;
        for (const list of [close, unload]) {
          if (list.includes(selected)) {
            list.splice(list.indexOf(selected), 1);
            list.push(selected);
          }
        }
        for (let i = 0; i < close.length; i += TAB_CLOSE_BATCH_SIZE) {
          if (i) {
            await yieldToEventLoop();
          }
          if (window.closed) {
            break;
          }
          // Synced copies of these tabs in this window may have closed with
          // an earlier batch.
          const batch = close
            .slice(i, i + TAB_CLOSE_BATCH_SIZE)
            .filter(tab => !tab.closing);
          if (!batch.length) {
            continue;
          }
          const closedHere = await this.#closeTabs(window, batch);
          for (const tab of closedHere) {
            closed.add(this.#tabKey(tab));
          }
          // A tab still open after the timeout keeps a live page while its
          // data is cleared. Tabs that went with their window are gone.
          if (closedHere.length < batch.length && !window.closed) {
            failed = true;
          }
        }
        for (const [i, tab] of unload.entries()) {
          if (i || close.length) {
            await yieldToEventLoop();
          }
          if (window.closed) {
            break;
          }
          // Planned before the first wait: the tab may have been closed
          // since, or unloaded along with a synced copy in another window.
          if (tab.closing || !tab.isConnected) {
            continue;
          }
          if (tab.hasAttribute("pending")) {
            unloaded.add(this.#tabKey(tab));
            continue;
          }
          await unloadTab(window, tab);
          // A page can refuse to unload from its beforeunload handler, or
          // the unload can be blocked for the whole window. Its page then
          // stays live while its data is cleared and can write it back.
          if (tab.hasAttribute("pending")) {
            unloaded.add(this.#tabKey(tab));
          } else if (!window.closed) {
            // A tab that went with its window is gone, not live.
            failed = true;
          }
        }
      } catch (error) {
        console.error("ZenFire: could not close or unload tabs", error);
        failed = true;
      }
    }
    return {
      closedTabs: closed.size,
      unloadedTabs: unloaded.size,
      closedSites,
      keptTabs,
      keptSites,
      failed,
    };
  }

  /**
   * Sites with cookies, site storage or service workers. Partitioned data (a
   * site embedded in another one) counts for both: the embedded site, and the
   * top-level site it is kept under.
   *
   * @returns {Promise<Map<string, nsIPrincipal[]>>} Each site, with the
   *   principals whose host belongs to it
   */
  async #sitesWithStorage() {
    const sites = new Map();
    const add = (site, principal = null) => {
      if (!site) {
        return;
      }
      if (!sites.has(site)) {
        sites.set(site, []);
      }
      if (principal) {
        sites.get(site).push(principal);
      }
    };
    const principals = await new lazy.PrincipalsCollector().getAllPrincipals();
    for (const principal of principals) {
      if (
        principal.privateBrowsingId ||
        !(principal.schemeIs("http") || principal.schemeIs("https"))
      ) {
        continue;
      }
      add(siteForHost(principal.host), principal);
      const { partitionKey } = principal.originAttributes;
      if (partitionKey) {
        try {
          add(ChromeUtils.getBaseDomainFromPartitionKey(partitionKey));
        } catch {
          // Not a partition key this build understands; the embedded site's
          // own entry above still clears it.
        }
      }
    }
    return sites;
  }

  /**
   * @param {string} site
   * @param {number} flags
   * @returns {Promise<number>} The flags that failed to clear, or 0
   */
  #clearSite(site, flags) {
    return new Promise(resolve => {
      try {
        Services.clearData.deleteDataFromSite(
          site,
          NOT_PRIVATE,
          true /* user request */,
          flags,
          resolve
        );
      } catch (error) {
        console.error(`ZenFire: could not clear ${site}`, error);
        resolve(flags);
      }
    });
  }

  /**
   * @param {nsIPrincipal} principal
   * @param {number} flags
   * @returns {Promise<number>} The flags that failed to clear, or 0
   */
  #clearPrincipal(principal, flags) {
    return new Promise(resolve => {
      try {
        Services.clearData.deleteDataFromPrincipal(
          principal,
          true /* user request */,
          flags,
          resolve
        );
      } catch (error) {
        console.error(`ZenFire: could not clear ${principal.origin}`, error);
        resolve(flags);
      }
    });
  }

  /**
   * Clears a site that has a fireproof subdomain by its exact hosts: the
   * principals found with data, plus the site's own http and https origins.
   * HSTS is left alone, because its cleaner resets subdomains too.
   *
   * @param {string} site
   * @param {nsIPrincipal[]} principals
   * @param {number} flags
   * @returns {Promise<number>} The flags that failed to clear, or 0
   */
  async #clearExactSite(site, principals, flags) {
    const exactFlags = flags & ~Ci.nsIClearDataService.CLEAR_HSTS;
    const all = [...principals];
    for (const scheme of ["https://", "http://"]) {
      try {
        all.push(
          Services.scriptSecurityManager.createContentPrincipalFromOrigin(
            scheme + site
          )
        );
      } catch {
        // Not a valid origin; the principals with data still get cleared.
      }
    }
    let failed = 0;
    for (const principal of all) {
      failed |= await this.#clearPrincipal(principal, exactFlags);
    }
    return failed;
  }

  /**
   * Clears sites in batches.
   *
   * @param {Array<{site: string, flags: number, principals: nsIPrincipal[]|null}>} jobs
   *   Sites with the flags to clear. With `principals`, the site is cleared
   *   by its exact hosts.
   * @param {string[]} failures - Sites that fail are added here
   * @param {number} batchSize - How many sites are cleared between two
   *   yields to the event loop
   */
  async #clearSites(jobs, failures, batchSize) {
    for (let i = 0; i < jobs.length; i += batchSize) {
      if (i) {
        await yieldToEventLoop();
      }
      await Promise.all(
        jobs
          .slice(i, i + batchSize)
          .map(async ({ site, flags, principals }) => {
            const failed = principals
              ? await this.#clearExactSite(site, principals, flags)
              : await this.#clearSite(site, flags);
            if (failed) {
              failures.push(site);
            }
          })
      );
    }
  }

  /**
   * @returns {Promise<Array<{url: string, site: string}>>} Every web page in
   *   history, with its site
   */
  async #historyPages() {
    const db = await lazy.PlacesUtils.promiseDBConnection();
    // Sqlite.sys.mjs only runs a LIKE whose pattern is a bound parameter.
    const rows = await db.execute(
      `SELECT p.url, o.prefix, o.host
       FROM moz_places p JOIN moz_origins o ON o.id = p.origin_id
       WHERE o.prefix LIKE :web`,
      { web: "http%" }
    );
    const siteOfOrigin = new Map();
    const pages = [];
    for (const [i, row] of rows.entries()) {
      if (i && i % HISTORY_ROWS_PER_TURN === 0) {
        await yieldToEventLoop();
      }
      // The host may carry a port, so let a URI take it apart.
      const origin =
        row.getResultByName("prefix") + row.getResultByName("host");
      if (!siteOfOrigin.has(origin)) {
        siteOfOrigin.set(origin, siteForSpec(origin));
      }
      const site = siteOfOrigin.get(origin);
      if (site) {
        pages.push({ url: row.getResultByName("url"), site });
      }
    }
    return pages;
  }

  /**
   * Forgets recently closed tabs and windows of normal windows that visited a
   * burned site, frames included.
   *
   * @param {function(string): boolean} isBurned
   */
  #forgetClosedTabs(isBurned) {
    const entryIsBurned = entry =>
      isBurned(siteForSpec(entry.url)) || !!entry.children?.some(entryIsBurned);
    const tabIsBurned = tabState => !!tabState?.entries?.some(entryIsBurned);

    const { SessionStore } = lazy;
    for (const window of this.#windows()) {
      for (const closedTab of SessionStore.getClosedTabDataForWindow(window)) {
        if (tabIsBurned(closedTab.state)) {
          SessionStore.forgetClosedTabById(closedTab.closedId, window);
        }
      }
    }
    // Firefox keeps no closed private windows. A closed window is forgotten
    // as a whole, its fireproof tabs too, if any of its tabs visited a
    // burned site.
    for (const closedWindow of SessionStore.getClosedWindowData()) {
      const tabs = [
        ...(closedWindow.tabs || []),
        ...(closedWindow._closedTabs || []).map(closedTab => closedTab.state),
        ...(closedWindow.closedGroups || []).flatMap(group =>
          (group.tabs || []).map(closedTab => closedTab.state)
        ),
      ];
      if (tabs.some(tabIsBurned)) {
        SessionStore.forgetClosedWindowById(closedWindow.closedId);
      }
    }
  }

  /**
   * @returns {Promise<number>} The flags that failed to clear, or 0
   */
  #clearCaches() {
    return new Promise(resolve => {
      Services.clearData.deleteData(cacheFlags(), resolve);
    });
  }

  /**
   * Burns browsing data without asking. Use `confirmAndBurn` from the UI.
   *
   * @param {object} [options]
   * @param {function(string): void} [options.onStep] - Called after each
   *   step with its name; the timing probe uses it to place main-thread
   *   pauses.
   * @returns {Promise<{closedTabs: number, unloadedTabs: number, clearedSites: string[], historySites: string[], historyPages: number, failures: string[]}|null>}
   *   What was burned, or null if a burn was already running. `failures`
   *   names the sites or parts that could not be cleared.
   */
  async burn({ onStep } = {}) {
    if (this.#burning) {
      return null;
    }
    this.#setBurning(true);
    const step = name => {
      try {
        onStep?.(name);
      } catch (error) {
        console.error(error);
      }
    };
    try {
      const fireproofSites = this.fireproofSites();
      const failures = [];

      // List the sites with data before closing anything, so a failure here
      // can't leave closed tabs behind an unfinished burn. The rest still runs
      // and the failure is reported.
      let sites = new Map();
      try {
        sites = await this.#sitesWithStorage();
      } catch (error) {
        console.error("ZenFire: could not list sites with data", error);
        failures.push("site data");
      }
      step("sites listed");
      let pages = null;
      try {
        pages = await this.#historyPages();
      } catch (error) {
        // Reported only if the second read below fails too.
        console.error("ZenFire: could not read history", error);
      }
      step("history read");

      // Tabs go before any clearing, so no live page writes its data back
      // after it is cleared.
      const tabs = await this.#burnTabs(fireproofSites);
      if (tabs.failed) {
        failures.push("tabs");
      }
      step("tabs closed");

      // A site marked while the tabs closed stays protected.
      for (const site of this.fireproofSites()) {
        fireproofSites.add(site);
      }
      const isBurned = site => !!site && !fireproofSites.has(site);

      // Closed tabs and kept (unloaded) tabs may have written data after
      // the sites were listed, so their sites get the full clear too.
      const tabSites = [...tabs.closedSites, ...tabs.keptSites];
      for (const site of tabSites) {
        if (site && !sites.has(site)) {
          sites.set(site, []);
        }
      }

      // Read history again: pages still loading or redirecting while the
      // tabs closed may have recorded visits since the first read. The
      // first read stays the fallback.
      try {
        pages = await this.#historyPages();
      } catch (error) {
        console.error("ZenFire: could not read history again", error);
        if (!pages) {
          failures.push("history");
        }
      }
      const clearedSites = [...sites.keys()].filter(isBurned).sort();
      const burnedPages = (pages || []).filter(page => isBurned(page.site));
      const historySites = [...new Set(burnedPages.map(page => page.site))]
        .filter(site => !sites.has(site))
        .sort();
      const job = (site, flags) => ({
        site,
        flags,
        principals: hasFireproofSubdomain(site, fireproofSites)
          ? sites.get(site) || []
          : null,
      });
      // Once now, and once more after the clear below, in case the
      // unloaded pages' last storage updates arrive late.
      const forgetSessionStorage = () => {
        try {
          this.#forgetSessionStorage(tabs.keptTabs, isBurned);
        } catch (error) {
          console.error("ZenFire: could not forget session storage", error);
          if (!failures.includes("session storage")) {
            failures.push("session storage");
          }
        }
      };
      forgetSessionStorage();
      await yieldToEventLoop();
      await this.#clearSites(
        clearedSites.map(site => job(site, siteDataFlags())),
        failures,
        FULL_CLEAR_BATCH_SIZE
      );
      step("sites with data cleared");
      await yieldToEventLoop();
      await this.#clearSites(
        historySites.map(site => job(site, historySiteFlags())),
        failures,
        CLEAR_BATCH_SIZE
      );
      step("sites cleared");
      forgetSessionStorage();

      // Bookmarked pages keep their bookmark.
      let historyPages = 0;
      try {
        for (let i = 0; i < burnedPages.length; i += HISTORY_CHUNK_SIZE) {
          if (i) {
            await yieldToEventLoop();
          }
          const chunk = burnedPages.slice(i, i + HISTORY_CHUNK_SIZE);
          await lazy.PlacesUtils.history.remove(chunk.map(page => page.url));
          historyPages += chunk.length;
        }
      } catch (error) {
        console.error("ZenFire: could not remove history", error);
        failures.push("history");
      }
      step("history removed");
      try {
        this.#forgetClosedTabs(isBurned);
      } catch (error) {
        console.error("ZenFire: could not forget closed tabs", error);
        failures.push("closed tabs");
      }
      step("closed tabs forgotten");
      if (await this.#clearCaches()) {
        failures.push("caches");
      }
      step("caches cleared");
      if (failures.length) {
        console.error("ZenFire: some data could not be burned", failures);
      }

      return {
        closedTabs: tabs.closedTabs,
        unloadedTabs: tabs.unloadedTabs,
        clearedSites,
        historySites,
        historyPages,
        failures,
      };
    } finally {
      this.#setBurning(false);
    }
  }

  /**
   * @param {Window} window
   * @param {string[]} sites
   * @returns {Promise<string>} The sites as a list, naming at most
   *   MAX_LISTED_SITES of them
   */
  async #formatSiteList(window, sites) {
    const items = sites.slice(0, MAX_LISTED_SITES);
    if (sites.length > items.length) {
      items.push(
        await window.document.l10n.formatValue("zen-fire-confirm-more-sites", {
          count: sites.length - items.length,
        })
      );
    }
    return new Intl.ListFormat(Services.locale.appLocalesAsBCP47, {
      type: "conjunction",
    }).format(items);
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
    const [title, message, accept] = await window.document.l10n.formatValues([
      "zen-fire-confirm-title",
      {
        id: "zen-fire-confirm-message",
        args: {
          closeCount,
          unloadCount,
          fireproofCount: fireproofSites.length,
          fireproofSites: await this.#formatSiteList(window, fireproofSites),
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

    let result = null;
    let failed = false;
    try {
      result = await this.burn();
    } catch (error) {
      console.error("ZenFire: the burn failed", error);
      failed = true;
    }
    if (!result && !failed) {
      // Another window started a burn while this dialog was open. That burn
      // shows its own toast.
      return false;
    }
    if (!window.closed) {
      window.gZenUIManager?.showToast(
        result && !result.failures.length
          ? "zen-fire-burned-toast"
          : "zen-fire-burned-partly-toast",
        {
          l10nArgs: {
            // Every burned site, also those known only from history.
            siteCount:
              (result?.clearedSites.length ?? 0) +
              (result?.historySites.length ?? 0),
          },
        }
      );
    }
    return !!result;
  }
}

export const ZenFire = new nsZenFire();

/**
 * The customizable "Burn browsing data" toolbar button. It starts in the
 * Customize palette, not on a toolbar.
 */
export const ZenFireWidget = {
  id: FIRE_BUTTON_ID,
  l10nId: FIRE_BUTTON_L10N_ID,
  // A button built while a burn runs, e.g. in a new window, says so too.
  onCreated(node) {
    if (ZenFire.isBurning) {
      labelFireButton(node, true);
    }
  },
  onCommand(event) {
    ZenFire.confirmAndBurn(event.target.ownerGlobal).catch(console.error);
  },
};
