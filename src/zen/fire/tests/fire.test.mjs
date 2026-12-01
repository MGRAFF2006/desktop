/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

// Runs the real ZenFire module against stand-ins for the Firefox services it
// calls, to check what a burn asks Firefox to clear and which tabs it touches.
// browser_fire_button.js checks the same rules against real cookies.

import assert from "node:assert/strict";
import test from "node:test";

// The real nsIClearDataService values, so the flag checks mean something.
const CLEAR = {
  CLEAR_COOKIES: 1 << 0,
  CLEAR_NETWORK_CACHE: 1 << 1,
  CLEAR_IMAGE_CACHE: 1 << 2,
  CLEAR_JS_CACHE: 1 << 3,
  CLEAR_DOWNLOADS: 1 << 4,
  CLEAR_TLS_TOKEN_CACHE: 1 << 5,
  CLEAR_MEDIA_DEVICES: 1 << 6,
  CLEAR_DOM_QUOTA: 1 << 7,
  CLEAR_DOM_PUSH_NOTIFICATIONS: 1 << 9,
  CLEAR_HISTORY: 1 << 10,
  CLEAR_MESSAGING_LAYER_SECURITY_STATE: 1 << 11,
  CLEAR_AUTH_TOKENS: 1 << 12,
  CLEAR_AUTH_CACHE: 1 << 13,
  CLEAR_SITE_PERMISSIONS: 1 << 14,
  CLEAR_CONTENT_PREFERENCES: 1 << 15,
  CLEAR_HSTS: 1 << 16,
  CLEAR_EME: 1 << 17,
  CLEAR_REPORTS: 1 << 18,
  CLEAR_CERT_EXCEPTIONS: 1 << 20,
  CLEAR_CSS_CACHE: 1 << 22,
  CLEAR_PREFLIGHT_CACHE: 1 << 23,
  CLEAR_CLIENT_AUTH_REMEMBER_SERVICE: 1 << 24,
  CLEAR_CREDENTIAL_MANAGER_STATE: 1 << 25,
  CLEAR_FINGERPRINTING_PROTECTION_STATE: 1 << 28,
  CLEAR_BOUNCE_TRACKING_PROTECTION_STATE: 1 << 29,
  CLEAR_SHUTDOWN_EXCEPTIONS: 1 << 31,
};
CLEAR.CLEAR_PERMISSIONS =
  CLEAR.CLEAR_SITE_PERMISSIONS | CLEAR.CLEAR_SHUTDOWN_EXCEPTIONS;
CLEAR.CLEAR_ALL_CACHES =
  CLEAR.CLEAR_NETWORK_CACHE |
  CLEAR.CLEAR_IMAGE_CACHE |
  CLEAR.CLEAR_JS_CACHE |
  CLEAR.CLEAR_CSS_CACHE |
  CLEAR.CLEAR_PREFLIGHT_CACHE |
  CLEAR.CLEAR_HSTS;
CLEAR.CLEAR_DOM_STORAGES =
  CLEAR.CLEAR_DOM_QUOTA |
  CLEAR.CLEAR_DOM_PUSH_NOTIFICATIONS |
  CLEAR.CLEAR_REPORTS;

function uri(spec) {
  const url = new URL(spec);
  const scheme = url.protocol.slice(0, -1);
  return {
    spec,
    host: url.hostname,
    schemeIs: s => s === scheme,
  };
}

// CustomizableUI listeners live as long as the module, across tests.
const cuiListeners = new Set();

// Every test resets this; the stubs below read from it.
let env;

function resetEnv() {
  env = {
    permissions: new Map(),
    principals: [],
    historyRows: [],
    removedHistory: [],
    closedWindows: [],
    forgottenTabs: [],
    forgottenWindows: [],
    windows: [],
    tabStates: new Map(),
    clearedSites: [],
    globalClears: [],
    notifications: [],
    prompt: { answer: 1, calls: [] },
    principalsError: null,
    clearedPrincipals: [],
    tabStateCache: new Map(),
    yields: 0,
    timeline: [],
    historyReads: 0,
    failHistoryRead: 0,
    onCloseTabs: null,
    onUnload: null,
    fireWidget: { disabled: false, instances: [] },
    events: [],
  };
}
resetEnv();

globalThis.Ci = { nsIClearDataService: CLEAR };

globalThis.ChromeUtils = {
  defineESModuleGetters(target) {
    Object.assign(target, {
      PlacesUtils: {
        promiseDBConnection: async () => ({
          execute: async sql => {
            // Sqlite.sys.mjs refuses a LIKE pattern that isn't a bound
            // parameter.
            if (/\bLIKE\b\s(?![@:?])/i.test(sql)) {
              throw new Error("Please enter a LIKE clause with bindings");
            }
            env.historyReads++;
            if (
              env.failHistoryRead === "always" ||
              env.historyReads === env.failHistoryRead
            ) {
              throw new Error("history read failed");
            }
            return env.historyRows.map(([url, prefix, host]) => ({
              getResultByName: name => ({ url, prefix, host })[name],
            }));
          },
        }),
        history: {
          remove: async urls => {
            env.timeline.push(urls.length);
            env.removedHistory.push(...urls);
          },
        },
      },
      PrincipalsCollector: class {
        async getAllPrincipals() {
          env.events.push("collect");
          if (env.principalsError) {
            throw env.principalsError;
          }
          return env.principals;
        }
      },
      PrivateBrowsingUtils: { isWindowPrivate: window => !!window.private },
      CustomizableUI: {
        getWidget: () => env.fireWidget,
        addListener: listener => cuiListeners.add(listener),
      },
      // Timer.sys.mjs; runs the timers sooner.
      setTimeout: (callback, delay) => setTimeout(callback, Math.min(delay, 5)),
      // Only the parts of TabStateCache.update the module uses.
      TabStateCache: {
        get: key => env.tabStateCache.get(key),
        update(key, { storagechange }) {
          const storage = env.tabStateCache.get(key)?.storage ?? {};
          for (const [origin, value] of Object.entries(storagechange)) {
            if (value === null) {
              delete storage[origin];
            }
          }
        },
      },
      SessionStore: {
        getTabState: tab => env.tabStates.get(tab),
        getClosedTabDataForWindow: window => window.closedTabs,
        forgetClosedTabById: (closedId, window) =>
          env.forgottenTabs.push([closedId, window]),
        getClosedWindowData: () => env.closedWindows,
        forgetClosedWindowById: closedId => env.forgottenWindows.push(closedId),
      },
    });
  },
  getBaseDomainFromPartitionKey: key => key.match(/^\(https?,([^,)]+)/)[1],
};

globalThis.Services = {
  eTLD: {
    // Two labels are enough for the made-up domains used here.
    getSchemelessSiteFromHost: host => host.split(".").slice(-2).join("."),
  },
  io: { newURI: uri },
  scriptSecurityManager: {
    createContentPrincipalFromOrigin: origin => ({
      origin,
      host: new URL(origin).hostname,
    }),
  },
  perms: {
    ALLOW_ACTION: 1,
    UNKNOWN_ACTION: 0,
    EXPIRE_NEVER: 0,
    testExactPermissionFromPrincipal: (principal, type) =>
      env.permissions.get(`${principal.origin} ${type}`)?.capability ?? 0,
    addFromPrincipal(principal, type, capability) {
      env.permissions.set(`${principal.origin} ${type}`, {
        principal,
        type,
        capability,
      });
    },
    removeFromPrincipal(principal, type) {
      env.permissions.delete(`${principal.origin} ${type}`);
    },
    getAllByTypes: types =>
      [...env.permissions.values()].filter(p => types.includes(p.type)),
  },
  obs: {
    notifyObservers: (subject, topic, data) =>
      env.notifications.push([topic, data]),
  },
  wm: { getEnumerator: () => env.windows },
  tm: {
    dispatchToMainThread(callback) {
      env.yields++;
      env.timeline.push("yield");
      env.events.push("yield");
      setImmediate(callback);
    },
  },
  clearData: {
    deleteDataFromSite(site, pattern, isUserRequest, flags, callback) {
      env.clearedSites.push({ site, pattern, isUserRequest, flags });
      env.timeline.push({ site });
      callback(0);
    },
    deleteDataFromPrincipal(principal, isUserRequest, flags, callback) {
      env.clearedPrincipals.push({ host: principal.host, flags });
      callback(0);
    },
    deleteData(flags, callback) {
      env.globalClears.push(flags);
      callback(0);
    },
  },
  locale: { appLocalesAsBCP47: ["en-US"] },
  prompt: {
    BUTTON_POS_0: 1,
    BUTTON_POS_1: 1 << 8,
    BUTTON_TITLE_IS_STRING: 127,
    BUTTON_TITLE_CANCEL: 2,
    BUTTON_POS_1_DEFAULT: 1 << 24,
    confirmEx(window, title, message, flags, accept) {
      env.prompt.calls.push({ title, message, flags, accept });
      // The real dialog spins the event loop; other code can run meanwhile.
      env.prompt.whileOpen?.();
      return env.prompt.answer;
    },
  },
};

const { ZenFire, ZenFireWidget, FIREPROOF_PERMISSION } =
  await import("../ZenFire.sys.mjs");

// A toolbar button node; Fluent sets its label and tooltip.
function buttonNode() {
  const node = { id: "zen-fire-button", l10nId: "zen-fire-button" };
  node.ownerDocument = {
    l10n: { setAttributes: (element, id) => (element.l10nId = id) },
  };
  return node;
}

function makePrincipal(
  origin,
  { partitionKey = "", privateBrowsingId = 0 } = {}
) {
  const url = new URL(origin);
  const scheme = url.protocol.slice(0, -1);
  return {
    host: url.hostname,
    privateBrowsingId,
    originAttributes: { partitionKey, privateBrowsingId },
    schemeIs: s => s === scheme,
  };
}

function makeTab(spec, { pinned = false, attributes = [], id = "" } = {}) {
  const attrs = new Set(attributes);
  const listeners = [];
  return {
    id,
    pinned,
    closing: false,
    isConnected: true,
    linkedBrowser: { currentURI: uri(spec), permanentKey: {} },
    hasAttribute: name => attrs.has(name),
    setAttribute: name => attrs.add(name),
    addEventListener: (type, listener) => listeners.push(listener),
    dispatchClose() {
      listeners.splice(0).forEach(listener => listener());
    },
  };
}

function browserWindow(tabs, { isPrivate = false } = {}) {
  const unloadListeners = new Set();
  const window = {
    closed: false,
    private: isPrivate,
    addEventListener(type, listener) {
      if (type === "unload") {
        unloadListeners.add(listener);
      }
    },
    removeEventListener(type, listener) {
      unloadListeners.delete(listener);
    },
    // Closes the window: its unload listeners run.
    close() {
      window.closed = true;
      for (const listener of [...unloadListeners]) {
        listener();
      }
      unloadListeners.clear();
    },
    removed: [],
    unloaded: [],
    toasts: [],
    closedTabs: [],
    setTimeout: (callback, delay) => setTimeout(callback, Math.min(delay, 5)),
    gBrowser: {
      currentURI: tabs[0]?.linkedBrowser.currentURI,
      tabs,
      removeTabs(list, options) {
        env.onCloseTabs?.();
        env.events.push("close tabs");
        env.timeline.push(`close ${list.length}`);
        window.removed.push({ list, options });
        for (const tab of list) {
          // Glance finishes closing its tabs later; this one never does.
          if (!tab.hasAttribute("glance-id")) {
            tab.dispatchClose();
          }
        }
      },
      async explicitUnloadTabs(list) {
        env.onUnload?.(list);
        env.events.push(`unload ${list.length}`);
        window.unloaded.push(list);
        for (const tab of list) {
          // A page refusing to unload stays loaded.
          if (!tab.hasAttribute("refuses-unload")) {
            tab.setAttribute("pending");
          }
        }
      },
    },
    document: {
      l10n: {
        formatValues: async ids =>
          ids.map(id => (typeof id === "string" ? id : JSON.stringify(id))),
        formatValue: async (id, args) => `${args.count} more`,
      },
      // A Fire button on a toolbar of this window, if any.
      getElementById: id =>
        id === "zen-fire-button" ? (window.toolbarButton ?? null) : null,
    },
    gNavToolbox: {
      // The Customize palette keeps unplaced buttons outside the document.
      palette: {
        querySelector: selector =>
          selector === "#zen-fire-button"
            ? (window.paletteButton ?? null)
            : null,
      },
    },
    gZenUIManager: {
      showToast: (id, options) => window.toasts.push({ id, options }),
    },
  };
  return window;
}

test("a burn clears every site with data except fireproof ones", async () => {
  resetEnv();
  ZenFire.setFireproof("example.org", true);
  env.principals = [
    makePrincipal("https://mail.example.org"),
    makePrincipal("https://a.com"),
    // A tracker embedded in the fireproof site is still cleared.
    makePrincipal("https://tracker.net", {
      partitionKey: "(https,example.org)",
    }),
    // The fireproof site's data kept under another site goes with that site.
    makePrincipal("https://example.org", { partitionKey: "(https,b.com)" }),
    makePrincipal("https://p.com", { privateBrowsingId: 1 }),
    makePrincipal("moz-extension://1234"),
  ];
  env.historyRows = [
    ["https://www.c.com/a", "https://www.", "c.com"],
    ["https://www.c.com/b", "https://www.", "c.com"],
    ["http://localhost:8888/", "http://", "localhost:8888"],
    ["https://mail.example.org/inbox", "https://", "mail.example.org"],
  ];

  const result = await ZenFire.burn();

  const fullClears = env.clearedSites.filter(
    entry => entry.flags & CLEAR.CLEAR_COOKIES
  );
  const cleared = fullClears.map(entry => entry.site).sort();
  assert.deepEqual(cleared, ["a.com", "b.com", "tracker.net"]);
  assert.deepEqual(result.clearedSites, cleared);
  assert.deepEqual(result.failures, []);

  for (const entry of fullClears) {
    // Private browsing data is never cleared.
    assert.deepEqual(entry.pattern, { privateBrowsingId: 0 });
    assert.equal(entry.isUserRequest, true);
    for (const kept of [
      CLEAR.CLEAR_PERMISSIONS,
      CLEAR.CLEAR_AUTH_TOKENS,
      CLEAR.CLEAR_AUTH_CACHE,
      CLEAR.CLEAR_DOWNLOADS,
      CLEAR.CLEAR_CONTENT_PREFERENCES,
      CLEAR.CLEAR_CERT_EXCEPTIONS,
      CLEAR.CLEAR_CLIENT_AUTH_REMEMBER_SERVICE,
      // Its per-site cleaner ignores the non-private pattern.
      CLEAR.CLEAR_HISTORY,
    ]) {
      assert.equal(entry.flags & kept, 0, `flag ${kept} must not be cleared`);
    }
    for (const burned of [
      CLEAR.CLEAR_COOKIES,
      CLEAR.CLEAR_DOM_STORAGES,
      CLEAR.CLEAR_HSTS,
    ]) {
      assert.equal(entry.flags & burned, burned, `flag ${burned} is cleared`);
    }
  }

  // History of burned sites goes in one call; the fireproof site keeps its.
  assert.deepEqual(env.removedHistory, [
    "https://www.c.com/a",
    "https://www.c.com/b",
    "http://localhost:8888/",
  ]);
  assert.equal(result.historyPages, 3);

  // Caches go once, for every site; they hold no logins. HSTS is per site.
  assert.equal(env.globalClears.length, 1);
  const caches = CLEAR.CLEAR_ALL_CACHES & ~CLEAR.CLEAR_HSTS;
  assert.equal(env.globalClears[0] & caches, caches);
  assert.equal(
    env.globalClears[0] & ~(caches | CLEAR.CLEAR_MEDIA_DEVICES),
    0,
    "nothing but caches is cleared for every site"
  );

  // The fireproof mark itself survives.
  assert.ok(ZenFire.isFireproof("example.org"));
});

test("sites known only from history get their per-site state cleared", async () => {
  resetEnv();
  ZenFire.setFireproof("example.org", true);
  env.principals = [makePrincipal("https://a.com")];
  env.historyRows = [
    ["https://www.c.com/a", "https://www.", "c.com"],
    ["https://www.c.com/b", "https://www.", "c.com"],
    ["http://localhost:8888/", "http://", "localhost:8888"],
    // Has data too, so it gets the full clear, once.
    ["https://a.com/", "https://", "a.com"],
    ["https://mail.example.org/inbox", "https://", "mail.example.org"],
  ];

  const result = await ZenFire.burn();

  const bySite = Object.groupBy(env.clearedSites, entry => entry.site);
  assert.deepEqual(Object.keys(bySite).sort(), ["a.com", "c.com", "localhost"]);
  for (const site of ["c.com", "localhost"]) {
    assert.equal(bySite[site].length, 1, `${site} is cleared once`);
    const { flags, pattern } = bySite[site][0];
    assert.deepEqual(pattern, { privateBrowsingId: 0 });
    for (const burned of [
      CLEAR.CLEAR_HSTS,
      CLEAR.CLEAR_TLS_TOKEN_CACHE,
      CLEAR.CLEAR_FINGERPRINTING_PROTECTION_STATE,
      CLEAR.CLEAR_BOUNCE_TRACKING_PROTECTION_STATE,
    ]) {
      assert.equal(
        flags & burned,
        burned,
        `${site}: flag ${burned} is cleared`
      );
    }
    // Sites without data skip the cleaners that walk every cookie or origin.
    for (const skipped of [CLEAR.CLEAR_COOKIES, CLEAR.CLEAR_DOM_STORAGES]) {
      assert.equal(flags & skipped, 0, `${site}: flag ${skipped} is skipped`);
    }
  }
  assert.equal(bySite["a.com"].length, 1);
  assert.equal(
    bySite["a.com"][0].flags & CLEAR.CLEAR_COOKIES,
    CLEAR.CLEAR_COOKIES
  );
  assert.deepEqual(result.historySites, ["c.com", "localhost"]);
});

test("burning a parent of a fireproof site spares the fireproof subdomain", async () => {
  resetEnv();
  // Firefox's cookie cleaner matches a site by label suffix, so clearing
  // "localhost" by site would also clear the fireproof "app.localhost".
  ZenFire.setFireproof("app.localhost", true);
  env.principals = [
    makePrincipal("http://localhost:3000"),
    makePrincipal("http://app.localhost:3000"),
    makePrincipal("https://a.com"),
  ];
  env.historyRows = [
    ["http://localhost:3000/", "http://", "localhost:3000"],
    // Known only from history, with a fireproof subdomain.
    ["http://intranet/", "http://", "intranet"],
  ];
  ZenFire.setFireproof("wiki.intranet", true);

  await ZenFire.burn();

  const bySite = env.clearedSites.map(entry => entry.site).sort();
  assert.deepEqual(bySite, ["a.com"], "only a.com is cleared by site");
  const hosts = [...new Set(env.clearedPrincipals.map(entry => entry.host))];
  assert.deepEqual(hosts.sort(), ["intranet", "localhost"]);
  for (const entry of env.clearedPrincipals) {
    // HSTS is reset for the host and its subdomains, so it is left alone.
    assert.equal(entry.flags & CLEAR.CLEAR_HSTS, 0);
  }
  assert.ok(
    env.clearedPrincipals.some(
      entry => entry.host === "localhost" && entry.flags & CLEAR.CLEAR_COOKIES
    ),
    "localhost's own cookies are cleared by exact host"
  );
});

// The most sites cleared in a row without a yield in between.
function longestRunWithoutYield() {
  let run = 0;
  let longest = 0;
  for (const entry of env.timeline) {
    if (entry === "yield") {
      run = 0;
    } else if (entry?.site) {
      run++;
      longest = Math.max(longest, run);
    }
  }
  return longest;
}

test("clearing hundreds of sites yields to the event loop between small batches", async () => {
  resetEnv();
  env.historyRows = Array.from({ length: 95 }, (_, i) => [
    `https://s${i}.com/`,
    "https://",
    `s${i}.com`,
  ]);

  await ZenFire.burn();

  // At most 10 sites run between two yields, so input and painting get a
  // turn while hundreds of history-only sites are cleared.
  const longest = longestRunWithoutYield();
  assert.ok(longest <= 10, `${longest} sites ran without a yield`);
  assert.equal(env.clearedSites.length, 95, "every site is still cleared");
});

test("history is removed in chunks with a yield in between", async () => {
  resetEnv();
  env.historyRows = Array.from({ length: 600 }, (_, i) => [
    `https://news.com/${i}`,
    "https://",
    "news.com",
  ]);

  const result = await ZenFire.burn();

  // Only the Places calls and the yields after the first one.
  const history = env.timeline.slice(
    env.timeline.findIndex(entry => typeof entry === "number")
  );
  assert.deepEqual(history, [250, "yield", 250, "yield", 100]);
  assert.equal(env.removedHistory.length, 600);
  assert.equal(result.historyPages, 600);
});

test("a burn yields while reading history and between groups of tabs", async () => {
  resetEnv();
  env.historyRows = Array.from({ length: 1200 }, (_, i) => [
    `https://news.com/${i}`,
    "https://",
    "news.com",
  ]);
  const tabs = Array.from({ length: 9 }, (_, i) =>
    makeTab(`https://t${i}.com/`)
  );
  const pinned = [
    makeTab("https://p1.com/", { pinned: true }),
    makeTab("https://p2.com/", { pinned: true }),
  ];
  const window = browserWindow([...tabs, ...pinned]);
  window.gBrowser.selectedTab = tabs[0];
  env.windows = [window];
  const steps = [];

  const result = await ZenFire.burn({ onStep: step => steps.push(step) });

  // Reading 1,200 history rows yields twice before any tab closes.
  const beforeTabs = env.events.slice(0, env.events.indexOf("close tabs"));
  assert.deepEqual(beforeTabs, ["collect", "yield", "yield"]);
  // Tabs close at most 4 at a time and unload one at a time, with a yield
  // between groups.
  const tabEvents = env.timeline
    .slice(env.timeline.findIndex(entry => String(entry).startsWith("close")))
    .filter(entry => entry === "yield" || String(entry).startsWith("close"));
  assert.deepEqual(tabEvents.slice(0, 5), [
    "close 4",
    "yield",
    "close 4",
    "yield",
    "close 1",
  ]);
  assert.deepEqual(
    env.events.filter(event => event.startsWith("unload")),
    ["unload 1", "unload 1"]
  );
  assert.equal(result.closedTabs, 9);
  assert.equal(result.unloadedTabs, 2);
  // The selected tab closes last, so no tab that is about to close gets
  // selected and loaded in between.
  assert.deepEqual(window.removed.at(-1).list, [tabs[0]]);
  // Steps the probe uses to place main-thread pauses.
  for (const step of [
    "sites listed",
    "history read",
    "tabs closed",
    "sites cleared",
    "history removed",
    "caches cleared",
  ]) {
    assert.ok(steps.includes(step), `step ${step}`);
  }
});

test("sites with data are cleared at most 4 at a time", async () => {
  resetEnv();
  env.principals = Array.from({ length: 9 }, (_, i) =>
    makePrincipal(`https://d${i}.com`)
  );

  await ZenFire.burn();

  const longest = longestRunWithoutYield();
  assert.ok(longest <= 4, `${longest} sites with data ran without a yield`);
  assert.equal(env.clearedSites.length, 9);
});

test("a kept pinned tab's site gets the full clear even without data when listed", async () => {
  resetEnv();
  // Its page may write a cookie before it unloads.
  env.windows = [
    browserWindow([makeTab("https://quiet.com/app", { pinned: true })]),
  ];

  await ZenFire.burn();

  const quiet = env.clearedSites.filter(entry => entry.site === "quiet.com");
  assert.equal(quiet.length, 1);
  assert.equal(quiet[0].flags & CLEAR.CLEAR_COOKIES, CLEAR.CLEAR_COOKIES);
});

test("a kept tab's site is taken when the tab is chosen, not after it unloads", async () => {
  resetEnv();
  const pinned = makeTab("https://quiet.com/app", { pinned: true });
  // The user closes the tab right after it unloads; it then has no browser.
  env.onUnload = () => {
    pinned.linkedBrowser = null;
  };
  env.windows = [browserWindow([pinned])];

  await ZenFire.burn();

  const quiet = env.clearedSites.filter(entry => entry.site === "quiet.com");
  assert.equal(quiet.length, 1, "quiet.com still gets the full clear");
  assert.equal(quiet[0].flags & CLEAR.CLEAR_COOKIES, CLEAR.CLEAR_COOKIES);
});

test("history recorded while tabs close is burned too", async () => {
  resetEnv();
  env.historyRows = [["https://a.com/", "https://", "a.com"]];
  // A redirect finishing while the tabs close records another visit.
  env.onCloseTabs = () =>
    env.historyRows.push(["https://late.com/x", "https://", "late.com"]);
  env.windows = [browserWindow([makeTab("https://news.com/")])];

  const result = await ZenFire.burn();

  assert.deepEqual(env.removedHistory.sort(), [
    "https://a.com/",
    "https://late.com/x",
  ]);
  assert.ok(result.historySites.includes("late.com"));
});

test("a failed first history read isn't reported when the second one works", async () => {
  resetEnv();
  env.historyRows = [["https://a.com/", "https://", "a.com"]];
  env.failHistoryRead = 1;
  env.windows = [browserWindow([makeTab("https://news.com/")])];

  const result = await ZenFire.burn();

  assert.deepEqual(env.removedHistory, ["https://a.com/"]);
  assert.deepEqual(result.failures, []);
});

test("history is reported as failed only when both reads fail", async () => {
  resetEnv();
  env.historyRows = [["https://a.com/", "https://", "a.com"]];
  env.failHistoryRead = "always";
  env.windows = [browserWindow([makeTab("https://news.com/")])];

  const result = await ZenFire.burn();

  assert.deepEqual(env.removedHistory, []);
  assert.deepEqual(result.failures, ["history"]);
});

test("if history can't be read again after the tabs close, the first read is used", async () => {
  resetEnv();
  env.historyRows = [["https://a.com/", "https://", "a.com"]];
  env.failHistoryRead = 2;
  env.windows = [browserWindow([makeTab("https://news.com/")])];

  const result = await ZenFire.burn();

  assert.deepEqual(env.removedHistory, ["https://a.com/"]);
  assert.deepEqual(result.failures, []);
});

test("the selected pinned tab is unloaded last", async () => {
  resetEnv();
  const selected = makeTab("https://a.com/", { pinned: true });
  const other = makeTab("https://b.com/", { pinned: true });
  const window = browserWindow([selected, other]);
  window.gBrowser.selectedTab = selected;
  env.windows = [window];

  await ZenFire.burn();

  // Unloading the selected tab moves the selection; with the other burned
  // tabs already unloaded, it can't land on one of them.
  assert.deepEqual(window.unloaded, [[other], [selected]]);
});

test("a window closed while its tab is closing doesn't hang the burn", async () => {
  resetEnv();
  // A Glance tab closes after an animation, so it hasn't closed yet...
  const glance = makeTab("https://glance.com/", {
    attributes: ["glance-id"],
  });
  const window = browserWindow([glance]);
  // ...and its window closes meanwhile, which cancels the window's timers.
  window.setTimeout = () => {};
  env.windows = [window];

  const settled = await Promise.race([
    ZenFire.burn().then(() => true),
    new Promise(resolve => setTimeout(() => resolve(false), 500)),
  ]);

  assert.ok(settled, "the burn finishes");
  assert.equal(ZenFire.isBurning, false);
  assert.equal(env.fireWidget.disabled, false, "the Fire button is enabled");
});

test("an unload whose window closes doesn't hang the burn", async () => {
  resetEnv();
  const window = browserWindow([
    makeTab("https://chat.com/", { pinned: true }),
  ]);
  // Firefox's permit-unload promise never settles once its window closed.
  window.gBrowser.explicitUnloadTabs = () => {
    setTimeout(() => window.close(), 20);
    return new Promise(() => {});
  };
  env.windows = [window];

  const result = await Promise.race([
    ZenFire.burn(),
    new Promise(resolve => setTimeout(() => resolve("hung"), 500)),
  ]);

  assert.notEqual(result, "hung", "the burn finishes");
  // The tab went with its window; nothing of it is left to report.
  assert.deepEqual(result.failures, []);
  assert.equal(ZenFire.isBurning, false);
});

test("a burn waits for a slow answer to a leave-page prompt", async () => {
  resetEnv();
  const pinned = makeTab("https://chat.com/", { pinned: true });
  const window = browserWindow([pinned]);
  // The user takes a while to answer "Leave page?", then leaves.
  window.gBrowser.explicitUnloadTabs = list =>
    new Promise(resolve =>
      setTimeout(() => {
        list.forEach(tab => tab.setAttribute("pending"));
        resolve();
      }, 50)
    );
  env.windows = [window];

  const result = await ZenFire.burn();

  assert.ok(pinned.hasAttribute("pending"), "the tab is unloaded");
  assert.equal(result.unloadedTabs, 1);
  assert.deepEqual(result.failures, [], "a complete burn");
});

test("tabs of a window closed while they close aren't failures", async () => {
  resetEnv();
  const glance = makeTab("https://glance.com/", {
    attributes: ["glance-id"],
  });
  const window = browserWindow([glance]);
  // The window closes while its Glance tab is still closing.
  env.onCloseTabs = () => setTimeout(() => window.close(), 0);
  env.windows = [window];

  const result = await ZenFire.burn();

  assert.deepEqual(result.failures, []);
});

test("a window closed mid-burn still has its tabs' sites cleared", async () => {
  resetEnv();
  const first = browserWindow([makeTab("https://news.com/")]);
  // Neither site had data when the sites were listed.
  const second = browserWindow([
    makeTab("https://b.com/"),
    makeTab("https://chat.com/", { pinned: true }),
  ]);
  env.onCloseTabs = () => second.close();
  env.windows = [first, second];

  const result = await ZenFire.burn();

  for (const site of ["b.com", "chat.com"]) {
    assert.ok(
      result.clearedSites.includes(site),
      `${site} gets the full clear`
    );
  }
});

test("a synced copy unloaded with its original isn't unloaded again", async () => {
  resetEnv();
  const original = makeTab("https://chat.com/", { pinned: true, id: "p" });
  const copy = makeTab("https://chat.com/", { pinned: true, id: "p" });
  const first = browserWindow([original]);
  const second = browserWindow([copy]);
  // Window sync unloads the copy along with the original.
  const unload = first.gBrowser.explicitUnloadTabs;
  first.gBrowser.explicitUnloadTabs = async list => {
    await unload(list);
    copy.setAttribute("pending");
  };
  env.windows = [first, second];

  const result = await ZenFire.burn();

  assert.deepEqual(second.unloaded, []);
  assert.equal(result.unloadedTabs, 1, "counted once");
  assert.deepEqual(result.failures, []);
});

test("a window closed during the burn is skipped", async () => {
  resetEnv();
  const first = browserWindow([makeTab("https://news.com/")]);
  const second = browserWindow([
    makeTab("https://b.com/"),
    makeTab("https://chat.com/", { pinned: true }),
  ]);
  // The second window closes while the first one's tabs close.
  env.onCloseTabs = () => (second.closed = true);
  env.windows = [first, second];

  await ZenFire.burn();

  assert.deepEqual(second.removed, [], "its tabs aren't closed");
  assert.deepEqual(second.unloaded, [], "its tabs aren't unloaded");
});

test("the Fire button says a burn is running", async () => {
  resetEnv();
  const placed = buttonNode();
  let duringBurn = null;
  env.onCloseTabs = () => {
    // A window opened during the burn builds its button now.
    const built = buttonNode();
    ZenFireWidget.onCreated(built);
    duringBurn = { placed: placed.l10nId, built: built.l10nId };
  };
  const window = browserWindow([makeTab("https://news.com/")]);
  window.toolbarButton = placed;
  env.windows = [window];

  await ZenFire.burn();

  assert.deepEqual(duringBurn, {
    placed: "zen-fire-button-burning",
    built: "zen-fire-button-burning",
  });
  assert.equal(placed.l10nId, "zen-fire-button", "the label is back");
  const idle = buttonNode();
  ZenFireWidget.onCreated(idle);
  assert.equal(idle.l10nId, "zen-fire-button");
});

test("Fire buttons get their label back wherever they are", async () => {
  resetEnv();
  // CustomizableUI lists no instances for a widget in the palette.
  env.fireWidget.instances = [];
  const inPalette = buttonNode();
  const onToolbar = buttonNode();
  const first = browserWindow([]);
  first.paletteButton = inPalette;
  const second = browserWindow([]);
  second.toolbarButton = onToolbar;
  // A broken node doesn't keep the others from being relabelled.
  const third = browserWindow([]);
  third.toolbarButton = {
    ownerDocument: {
      l10n: {
        setAttributes() {
          throw new Error("no l10n");
        },
      },
    },
  };
  env.windows = [third, first, second];
  let duringBurn = null;
  env.onCloseTabs = () => (duringBurn = [inPalette.l10nId, onToolbar.l10nId]);
  first.gBrowser.tabs.push(makeTab("https://news.com/"));

  await ZenFire.burn();

  assert.deepEqual(duringBurn, [
    "zen-fire-button-burning",
    "zen-fire-button-burning",
  ]);
  assert.deepEqual(
    [inPalette.l10nId, onToolbar.l10nId],
    ["zen-fire-button", "zen-fire-button"]
  );
});

test("a Fire button inserted during or after a burn gets the matching label", async () => {
  resetEnv();
  const moved = buttonNode();
  const insert = node => {
    for (const listener of cuiListeners) {
      listener.onWidgetAfterDOMChange?.(node, null, {}, false);
    }
  };
  let duringBurn = null;
  env.onCloseTabs = () => {
    // Added to a toolbar mid-burn: CustomizableUI reuses an existing node,
    // so no onCreated runs.
    insert(moved);
    duringBurn = moved.l10nId;
  };
  env.windows = [browserWindow([makeTab("https://news.com/")])];

  await ZenFire.burn();
  assert.equal(duringBurn, "zen-fire-button-burning");

  // Moved again after the burn, the node isn't left saying "Burning…".
  moved.l10nId = "zen-fire-button-burning";
  insert(moved);
  assert.equal(moved.l10nId, "zen-fire-button");

  // Other widgets are left alone.
  const other = buttonNode();
  other.id = "other-button";
  other.l10nId = "other";
  insert(other);
  assert.equal(other.l10nId, "other");
});

test("a Fire button node outside any document is relabelled too", async () => {
  resetEnv();
  // Removed from a toolbar, the node may sit detached; the widget still
  // knows it per window.
  const detached = buttonNode();
  env.fireWidget.forWindow = () => ({ node: detached });
  let duringBurn = null;
  env.onCloseTabs = () => (duringBurn = detached.l10nId);
  env.windows = [browserWindow([makeTab("https://news.com/")])];

  await ZenFire.burn();

  assert.equal(duringBurn, "zen-fire-button-burning");
  assert.equal(detached.l10nId, "zen-fire-button");
});

test("the Fire button is disabled while a burn runs", async () => {
  resetEnv();
  let duringBurn = null;
  env.onCloseTabs = () =>
    (duringBurn = {
      burning: ZenFire.isBurning,
      disabled: env.fireWidget.disabled,
    });
  env.windows = [browserWindow([makeTab("https://news.com/")])];

  assert.equal(ZenFire.isBurning, false);
  await ZenFire.burn();

  assert.deepEqual(duringBurn, { burning: true, disabled: true });
  assert.equal(ZenFire.isBurning, false);
  assert.equal(env.fireWidget.disabled, false, "enabled again afterwards");
});

test("a burn forgets recently closed tabs and windows that visited a burned site", async () => {
  resetEnv();
  ZenFire.setFireproof("example.org", true);
  const normal = browserWindow([]);
  normal.closedTabs = [
    { closedId: 1, state: { entries: [{ url: "https://example.org/" }] } },
    // A burned site in a frame counts too.
    {
      closedId: 2,
      state: {
        entries: [
          {
            url: "https://example.org/",
            children: [{ url: "https://tracker.net/frame" }],
          },
        ],
      },
    },
    { closedId: 3, state: { entries: [{ url: "https://news.com/" }] } },
  ];
  const privateWindow = browserWindow([], { isPrivate: true });
  privateWindow.closedTabs = [
    { closedId: 4, state: { entries: [{ url: "https://news.com/" }] } },
  ];
  env.windows = [normal, privateWindow];
  env.closedWindows = [
    { closedId: 10, tabs: [{ entries: [{ url: "https://example.org/" }] }] },
    {
      closedId: 11,
      tabs: [{ entries: [{ url: "about:home" }] }],
      _closedTabs: [{ state: { entries: [{ url: "https://news.com/" }] } }],
    },
    // A closed window keeps the tabs of its closed tab groups separately.
    {
      closedId: 12,
      tabs: [{ entries: [{ url: "about:home" }] }],
      closedGroups: [
        { tabs: [{ state: { entries: [{ url: "https://news.com/" }] } }] },
      ],
    },
  ];

  await ZenFire.burn();

  assert.deepEqual(env.forgottenTabs, [
    [2, normal],
    [3, normal],
  ]);
  assert.deepEqual(env.forgottenWindows, [11, 12]);
});

test("a burn closes tabs of burned sites, unloads pinned ones, and leaves private windows alone", async () => {
  resetEnv();
  ZenFire.setFireproof("example.org", true);

  const news = makeTab("https://news.com/today");
  const fireproofTab = makeTab("https://www.example.org/inbox");
  const pinnedChat = makeTab("https://chat.com/", { pinned: true });
  const essential = makeTab("https://example.org/", {
    pinned: true,
    attributes: ["zen-essential"],
  });
  const essentialOfBurnedSite = makeTab("https://docs.com/", {
    attributes: ["zen-essential"],
  });
  const empty = makeTab("about:blank", { attributes: ["zen-empty-tab"] });
  const settings = makeTab("about:preferences");
  const unloadedPinned = makeTab("about:blank", {
    pinned: true,
    attributes: ["pending"],
  });
  env.tabStates.set(
    unloadedPinned,
    JSON.stringify({ entries: [{ url: "https://old.com/" }], index: 1 })
  );
  // An unloaded tab only knows its page from its saved session entry.
  const unloadedTab = makeTab("about:blank", { attributes: ["pending"] });
  env.tabStates.set(
    unloadedTab,
    JSON.stringify({
      entries: [{ url: "https://first.com/" }, { url: "https://pending.com/" }],
      index: 2,
    })
  );
  const normal = browserWindow([
    news,
    fireproofTab,
    pinnedChat,
    essential,
    essentialOfBurnedSite,
    empty,
    settings,
    unloadedPinned,
    unloadedTab,
  ]);
  const privateWindow = browserWindow([makeTab("https://news.com/")], {
    isPrivate: true,
  });
  env.windows = [privateWindow, normal];

  assert.deepEqual(ZenFire.previewTabs(), { closeCount: 2, unloadCount: 2 });

  const result = await ZenFire.burn();

  assert.equal(normal.removed.length, 1);
  assert.deepEqual(normal.removed[0].list, [news, unloadedTab]);
  assert.equal(normal.removed[0].options.skipSessionStore, true);
  assert.equal(normal.removed[0].options.skipGroupCheck, true);
  assert.equal(normal.removed[0].options.closeWindowWithLastTab, false);
  // One at a time, so the browser stays responsive.
  assert.deepEqual(normal.unloaded, [[pinnedChat], [essentialOfBurnedSite]]);
  assert.deepEqual(privateWindow.removed, []);
  assert.deepEqual(privateWindow.unloaded, []);
  assert.equal(result.closedTabs, 2);
  assert.equal(result.unloadedTabs, 2);

  // Sites of closed tabs are cleared even when nothing else knew about them.
  // Closed tabs' sites and kept tabs' sites, even without listed data.
  assert.deepEqual(result.clearedSites, [
    "chat.com",
    "docs.com",
    "news.com",
    "old.com",
    "pending.com",
  ]);
});

test("pinned tabs of burned sites don't get their sessionStorage back", async () => {
  resetEnv();
  ZenFire.setFireproof("fp.com", true);
  // SessionStore keeps an unloaded tab's sessionStorage and restores it when
  // the tab is selected again.
  const live = makeTab("https://example.org/app", { pinned: true });
  const pending = makeTab("https://a.com/", {
    pinned: true,
    attributes: ["pending"],
  });
  const storageOf = tab =>
    env.tabStateCache.get(tab.linkedBrowser.permanentKey).storage;
  env.tabStateCache.set(live.linkedBrowser.permanentKey, {
    storage: {
      "https://example.org": { token: "secret" },
      // A fireproof site's frame in the same tab keeps its storage.
      "https://fp.com": { kept: "1" },
    },
  });
  env.tabStateCache.set(pending.linkedBrowser.permanentKey, {
    storage: { "https://www.a.com": { token: "secret" } },
  });
  env.windows = [browserWindow([live, pending])];

  await ZenFire.burn();

  assert.deepEqual(storageOf(live), { "https://fp.com": { kept: "1" } });
  assert.deepEqual(storageOf(pending), {});
});

test("an error in the session cache doesn't stop the burn", async () => {
  resetEnv();
  const tab = makeTab("https://example.org/", { pinned: true });
  env.tabStateCache.set(tab.linkedBrowser.permanentKey, {
    get storage() {
      throw new Error("cache broke");
    },
  });
  env.historyRows = [["https://example.org/", "https://", "example.org"]];
  env.windows = [browserWindow([tab])];

  const result = await ZenFire.burn();

  assert.deepEqual(result.failures, ["session storage"]);
  assert.deepEqual(env.removedHistory, ["https://example.org/"]);
  assert.equal(env.globalClears.length, 1);
});

test("tabs that don't close or unload don't stop the burn or count as burned", async () => {
  resetEnv();
  // Window sync keeps a copy of each tab in every window under one id.
  const first = browserWindow([
    makeTab("https://news.com/", { id: "a" }),
    makeTab("https://glance.com/", { id: "g", attributes: ["glance-id"] }),
    makeTab("https://chat.com/", {
      id: "p",
      pinned: true,
      attributes: ["refuses-unload"],
    }),
  ]);
  const second = browserWindow([makeTab("https://news.com/", { id: "a" })]);
  env.windows = [first, second];

  assert.deepEqual(ZenFire.previewTabs(), { closeCount: 2, unloadCount: 1 });

  const result = await ZenFire.burn();

  assert.equal(result.closedTabs, 1, "the tab still open isn't counted");
  assert.equal(result.unloadedTabs, 0, "the refusing tab isn't counted");
  assert.deepEqual(result.clearedSites, ["chat.com", "glance.com", "news.com"]);
  // Their pages stayed live while their data was cleared.
  assert.ok(result.failures.includes("tabs"), "the burn reports it");
});

test("the toast doesn't claim success when a page refused to unload", async () => {
  resetEnv();
  const window = browserWindow([
    makeTab("https://chat.com/", {
      pinned: true,
      attributes: ["refuses-unload"],
    }),
  ]);
  env.windows = [window];
  env.prompt.answer = 0;

  assert.equal(await ZenFire.confirmAndBurn(window), true);
  assert.deepEqual(
    window.toasts.map(toast => toast.id),
    ["zen-fire-burned-partly-toast"]
  );
});

test("nothing burns unless the user confirms; Cancel is the default", async () => {
  resetEnv();
  ZenFire.setFireproof("example.org", true);
  ZenFire.setFireproof("bank.com", true);
  env.principals = [makePrincipal("https://a.com")];
  const window = browserWindow([makeTab("https://news.com/")]);
  env.windows = [window];

  env.prompt.answer = 1;
  assert.equal(await ZenFire.confirmAndBurn(window), false);
  assert.deepEqual(env.clearedSites, []);
  assert.deepEqual(window.removed, []);

  const [call] = env.prompt.calls;
  const prompt = globalThis.Services.prompt;
  assert.equal(
    call.flags & prompt.BUTTON_POS_1_DEFAULT,
    prompt.BUTTON_POS_1_DEFAULT
  );
  const args = JSON.parse(call.message).args;
  assert.deepEqual(args, {
    closeCount: 1,
    unloadCount: 0,
    fireproofCount: 2,
    fireproofSites: "bank.com and example.org",
  });

  env.prompt.answer = 0;
  assert.equal(await ZenFire.confirmAndBurn(window), true);
  assert.deepEqual(env.clearedSites.map(entry => entry.site).sort(), [
    "a.com",
    "news.com",
  ]);
  assert.deepEqual(window.toasts, [
    { id: "zen-fire-burned-toast", options: { l10nArgs: { siteCount: 2 } } },
  ]);
});

test("a dialog accepted while another window burns shows no failure", async () => {
  resetEnv();
  env.principals = [makePrincipal("https://a.com")];
  const window = browserWindow([]);
  env.windows = [window];

  // Another window's burn starts while this dialog is open.
  let otherBurn;
  env.prompt.whileOpen = () => (otherBurn = ZenFire.burn());
  env.prompt.answer = 0;
  assert.equal(await ZenFire.confirmAndBurn(window), false);
  assert.deepEqual(window.toasts, []);
  assert.ok(await otherBurn, "The other burn ran");
});

test("a failure to list sites with data doesn't abort the burn", async () => {
  resetEnv();
  env.principalsError = new Error("listOrigins failed");
  env.historyRows = [["https://a.com/", "https://", "a.com"]];
  const window = browserWindow([makeTab("https://news.com/")]);
  window.closedTabs = [
    { closedId: 1, state: { entries: [{ url: "https://a.com/" }] } },
  ];
  env.windows = [window];

  const result = await ZenFire.burn();

  // Sites are listed before any tab closes.
  assert.deepEqual(env.events.slice(0, 2), ["collect", "close tabs"]);
  assert.ok(result.failures.includes("site data"));
  // Everything else still runs.
  assert.deepEqual(
    env.clearedSites
      .filter(entry => entry.flags & CLEAR.CLEAR_COOKIES)
      .map(entry => entry.site),
    ["news.com"],
    "the closed tab's site is still cleared"
  );
  assert.deepEqual(env.removedHistory, ["https://a.com/"]);
  assert.deepEqual(env.forgottenTabs, [[1, window]]);
  assert.equal(env.globalClears.length, 1);
});

test("the toast counts every burned site, history-only ones too", async () => {
  resetEnv();
  env.principals = [makePrincipal("https://a.com")];
  env.historyRows = [
    ["https://a.com/", "https://", "a.com"],
    ["https://c.com/", "https://", "c.com"],
    ["https://d.com/", "https://", "d.com"],
  ];
  const window = browserWindow([]);
  env.windows = [window];
  env.prompt.answer = 0;

  await ZenFire.confirmAndBurn(window);

  assert.deepEqual(window.toasts, [
    { id: "zen-fire-burned-toast", options: { l10nArgs: { siteCount: 3 } } },
  ]);
  assert.deepEqual(env.notifications, [], "no burn notification is sent");
});

test("fireproof marks are kept per site in the permission manager", () => {
  resetEnv();
  const window = browserWindow([makeTab("https://mail.example.org/u/0")]);
  const site = ZenFire.fireproofableSite(window);
  assert.equal(site, "example.org");

  ZenFire.setFireproof(site, true);
  assert.ok(env.permissions.has(`https://example.org ${FIREPROOF_PERMISSION}`));
  assert.deepEqual([...ZenFire.fireproofSites()], ["example.org"]);
  // Nothing listens for a change notification, so none is sent.
  assert.deepEqual(env.notifications, []);

  ZenFire.setFireproof(site, false);
  assert.equal(ZenFire.isFireproof(site), false);

  // Private windows and non-web pages can't be marked.
  const privateWindow = browserWindow([makeTab("https://example.org/")], {
    isPrivate: true,
  });
  assert.equal(ZenFire.fireproofableSite(privateWindow), null);
  assert.equal(
    ZenFire.fireproofableSite(browserWindow([makeTab("about:home")])),
    null
  );
});
