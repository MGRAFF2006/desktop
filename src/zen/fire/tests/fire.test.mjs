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

// Every test resets this; the stubs below read from it.
let env;

function resetEnv() {
  env = {
    permissions: new Map(),
    principals: [],
    historyRows: [],
    windows: [],
    tabStates: new Map(),
    clearedSites: [],
    globalClears: [],
    notifications: [],
    prompt: { answer: 1, calls: [] },
  };
}
resetEnv();

globalThis.Ci = { nsIClearDataService: CLEAR };

globalThis.ChromeUtils = {
  defineESModuleGetters(target) {
    Object.assign(target, {
      PlacesUtils: {
        promiseDBConnection: async () => ({
          execute: async () =>
            env.historyRows.map(([prefix, host]) => ({
              getResultByName: name => ({ prefix, host })[name],
            })),
        }),
      },
      PrincipalsCollector: class {
        async getAllPrincipals() {
          return env.principals;
        }
      },
      PrivateBrowsingUtils: { isWindowPrivate: window => !!window.private },
      SessionStore: { getTabState: tab => env.tabStates.get(tab) },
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
  clearData: {
    deleteDataFromSite(site, pattern, isUserRequest, flags, callback) {
      env.clearedSites.push({ site, pattern, isUserRequest, flags });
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
      return env.prompt.answer;
    },
  },
};

const { ZenFire, FIREPROOF_PERMISSION } = await import("../ZenFire.sys.mjs");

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

function makeTab(spec, { pinned = false, attributes = [] } = {}) {
  const attrs = new Set(attributes);
  return {
    pinned,
    closing: false,
    linkedBrowser: { currentURI: uri(spec) },
    hasAttribute: name => attrs.has(name),
  };
}

function browserWindow(tabs, { isPrivate = false } = {}) {
  const window = {
    closed: false,
    private: isPrivate,
    removed: [],
    unloaded: [],
    toasts: [],
    gBrowser: {
      currentURI: tabs[0]?.linkedBrowser.currentURI,
      tabs,
      removeTabs(list, options) {
        window.removed.push({ list, options });
      },
      async explicitUnloadTabs(list) {
        window.unloaded.push(list);
      },
    },
    document: {
      l10n: {
        formatValues: async ids =>
          ids.map(id => (typeof id === "string" ? id : JSON.stringify(id))),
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
    ["https://www.", "c.com"],
    ["http://", "localhost:8888"],
    ["https://", "example.org"],
  ];

  const result = await ZenFire.burn();

  const cleared = env.clearedSites.map(entry => entry.site).sort();
  assert.deepEqual(cleared, [
    "a.com",
    "b.com",
    "c.com",
    "localhost",
    "tracker.net",
  ]);
  assert.deepEqual(result.clearedSites, cleared);
  assert.deepEqual(result.failedSites, []);

  for (const entry of env.clearedSites) {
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
    ]) {
      assert.equal(entry.flags & kept, 0, `flag ${kept} must not be cleared`);
    }
    for (const burned of [
      CLEAR.CLEAR_COOKIES,
      CLEAR.CLEAR_DOM_STORAGES,
      CLEAR.CLEAR_HISTORY,
    ]) {
      assert.equal(entry.flags & burned, burned, `flag ${burned} is cleared`);
    }
  }

  // Caches go once, for every site; they hold no logins.
  assert.equal(env.globalClears.length, 1);
  assert.equal(
    env.globalClears[0] & CLEAR.CLEAR_ALL_CACHES,
    CLEAR.CLEAR_ALL_CACHES
  );
  assert.equal(
    env.globalClears[0] & ~(CLEAR.CLEAR_ALL_CACHES | CLEAR.CLEAR_MEDIA_DEVICES),
    0
  );

  // The fireproof mark itself survives.
  assert.ok(ZenFire.isFireproof("example.org"));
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
  assert.deepEqual(normal.unloaded, [[pinnedChat, essentialOfBurnedSite]]);
  assert.deepEqual(privateWindow.removed, []);
  assert.deepEqual(privateWindow.unloaded, []);
  assert.equal(result.closedTabs, 2);
  assert.equal(result.unloadedTabs, 2);

  // Sites of closed tabs are cleared even when nothing else knew about them.
  assert.deepEqual(result.clearedSites, ["news.com", "pending.com"]);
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

test("fireproof marks are kept per site in the permission manager", () => {
  resetEnv();
  const window = browserWindow([makeTab("https://mail.example.org/u/0")]);
  const site = ZenFire.fireproofableSite(window);
  assert.equal(site, "example.org");

  ZenFire.setFireproof(site, true);
  assert.ok(env.permissions.has(`https://example.org ${FIREPROOF_PERMISSION}`));
  assert.deepEqual([...ZenFire.fireproofSites()], ["example.org"]);
  assert.deepEqual(env.notifications.at(-1), ["zen-fireproof-changed", site]);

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
