/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

// Wake times are local; pin the zone so DST cases mean the same everywhere.
process.env.TZ = "Europe/Berlin";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import * as model from "../ZenTabSnoozeModel.sys.mjs";

const {
  cleanEntries,
  cleanEntry,
  dueEntries,
  isSnoozableURL,
  nextWakeTime,
  snoozePresets,
  sortForDisplay,
  wakeTimeForPreset,
} = model;

function local(year, month, day, hour, minute = 0, second = 0) {
  return new Date(year, month - 1, day, hour, minute, second);
}

function presetsAt(date) {
  return Object.fromEntries(
    snoozePresets(date).map(preset => [
      preset.id,
      preset.wakeAt === null ? null : new Date(preset.wakeAt),
    ])
  );
}

function entry(overrides = {}) {
  return {
    id: "a",
    url: "https://example.com/",
    title: "Example",
    icon: null,
    workspaceId: "space-1",
    folderId: null,
    pinned: false,
    userContextId: 0,
    snoozedAt: 1,
    wakeAt: 100,
    ...overrides,
  };
}

// Presets

test("a Tuesday morning offers every preset at concrete local times", () => {
  const presets = presetsAt(local(2026, 12, 1, 10, 17, 42));
  assert.deepEqual(Object.keys(presets), [
    "later-today",
    "this-evening",
    "tomorrow",
    "weekend",
    "next-week",
    "until-reopened",
  ]);
  assert.deepEqual(presets["later-today"], local(2026, 12, 1, 13, 17));
  assert.deepEqual(presets["this-evening"], local(2026, 12, 1, 18));
  assert.deepEqual(presets.tomorrow, local(2026, 12, 2, 9));
  assert.deepEqual(presets.weekend, local(2026, 12, 5, 9));
  assert.deepEqual(presets["next-week"], local(2026, 12, 7, 9));
  assert.equal(presets["until-reopened"], null);
});

test("late in the day, presets that would land tomorrow or too soon are left out", () => {
  const evening = presetsAt(local(2026, 12, 1, 17, 30));
  assert.equal("this-evening" in evening, false, "evening under an hour away");
  assert.deepEqual(evening["later-today"], local(2026, 12, 1, 20, 30));

  const night = presetsAt(local(2026, 12, 1, 22, 0));
  assert.equal("later-today" in night, false, "three hours on is tomorrow");
  assert.equal("this-evening" in night, false);
  assert.deepEqual(night.tomorrow, local(2026, 12, 2, 9));
});

test("presets that coincide with an earlier one are offered once", () => {
  const friday = presetsAt(local(2026, 12, 4, 10));
  assert.equal("weekend" in friday, false, "Saturday 09:00 is tomorrow");
  assert.deepEqual(friday.tomorrow, local(2026, 12, 5, 9));

  const sunday = presetsAt(local(2026, 12, 6, 10));
  assert.equal("weekend" in sunday, false, "already the weekend");
  assert.equal("next-week" in sunday, false, "Monday 09:00 is tomorrow");
  assert.deepEqual(sunday.tomorrow, local(2026, 12, 7, 9));

  const monday = presetsAt(local(2026, 12, 7, 10));
  assert.deepEqual(monday["next-week"], local(2026, 12, 14, 9));
});

test("wake times stay at 09:00 local time across the end of summer time", () => {
  // Summer time ends on Sunday 2026-10-25 in Berlin, between Saturday
  // ("tomorrow") and Monday ("next week").
  const presets = presetsAt(local(2026, 10, 23, 10));
  assert.equal(presets["next-week"].getHours(), 9);
  assert.equal(presets["next-week"].getDate(), 26);
  assert.equal(
    presets["next-week"] - presets.tomorrow,
    (2 * 24 + 1) * 60 * 60 * 1000,
    "the extra hour of the night is kept"
  );
});

test("a preset that is not offered right now has no wake time", () => {
  const now = local(2026, 12, 1, 22);
  assert.equal(wakeTimeForPreset("later-today", now), undefined);
  assert.equal(wakeTimeForPreset("nonsense", now), undefined);
  assert.equal(wakeTimeForPreset("until-reopened", now), null);
  assert.equal(
    wakeTimeForPreset("tomorrow", now),
    local(2026, 12, 2, 9).getTime()
  );
});

// Stored data

test("only ordinary pages can be snoozed and reopened from disk", () => {
  for (const url of [
    "https://example.com/a?b#c",
    "http://localhost:8080/",
    "file:///home/user/notes.html",
  ]) {
    assert.equal(isSnoozableURL(url), true, url);
  }
  for (const url of [
    "",
    null,
    "about:blank",
    "about:newtab",
    "about:home",
    "about:preferences",
    "about:config",
    "javascript:alert(1)",
    "data:text/html,hi",
    "chrome://browser/content/browser.xhtml",
    "resource://gre/modules/Services.sys.mjs",
    "moz-extension://id/page.html",
    "not a url",
    `https://example.com/${"a".repeat(9000)}`,
  ]) {
    assert.equal(isSnoozableURL(url), false, String(url));
  }
});

test("stored entries are validated and bounded", () => {
  assert.equal(cleanEntry(null), null);
  assert.equal(cleanEntry(entry({ id: "" })), null);
  assert.equal(cleanEntry(entry({ url: "javascript:alert(1)" })), null);

  const cleaned = cleanEntry(
    entry({
      title: "x".repeat(600),
      icon: "https://tracker.example/icon.png",
      workspaceId: 5,
      pinned: "yes",
      userContextId: -3,
      wakeAt: "soon",
      extra: "dropped",
    })
  );
  assert.equal(cleaned.title.length, 500);
  assert.equal(cleaned.icon, null, "remote icons need a loading principal");
  assert.equal(cleaned.workspaceId, null);
  assert.equal(cleaned.pinned, false);
  assert.equal(cleaned.userContextId, 0);
  assert.equal(cleaned.wakeAt, null, "an invalid time means saved for later");
  assert.equal("extra" in cleaned, false);

  assert.equal(
    cleanEntry(entry({ icon: "data:image/png;base64,AAAA" })).icon,
    "data:image/png;base64,AAAA"
  );
  assert.equal(
    cleanEntry(entry({ icon: `data:image/png;base64,${"A".repeat(20000)}` }))
      .icon,
    null
  );
});

test("a corrupt or foreign file yields only valid, unique entries", () => {
  assert.deepEqual(cleanEntries(null), []);
  assert.deepEqual(cleanEntries({ tabs: "nope" }), []);
  const entries = cleanEntries({
    tabs: [
      entry(),
      entry({ title: "duplicate" }),
      { id: "b" },
      entry({ id: "c" }),
    ],
  });
  assert.deepEqual(
    entries.map(item => [item.id, item.title]),
    [
      ["a", "Example"],
      ["c", "Example"],
    ]
  );
});

test("due entries, the next wake time and the display order", () => {
  const entries = [
    entry({ id: "later", wakeAt: 300 }),
    entry({ id: "saved-old", wakeAt: null, snoozedAt: 1 }),
    entry({ id: "due", wakeAt: 100 }),
    entry({ id: "saved-new", wakeAt: null, snoozedAt: 2 }),
  ];
  assert.deepEqual(
    dueEntries(entries, 100).map(item => item.id),
    ["due"]
  );
  assert.equal(nextWakeTime(entries), 100);
  assert.equal(nextWakeTime([entry({ wakeAt: null })]), null);
  assert.deepEqual(
    sortForDisplay(entries).map(item => item.id),
    ["due", "later", "saved-new", "saved-old"]
  );
  assert.equal(entries[0].id, "later", "sorting copies");
});

// Store, loaded from its source with fake platform services.

// Values made inside the vm context have that context's prototypes, which
// strict deep equality tells apart; compare their plain data instead.
function same(actual, expected, message) {
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
}

// Resolves lazy module getters the way Firefox does: each name is looked up
// as an export of the module at its URL, so a name the module doesn't export
// stays undefined here as well.
function chromeUtilsWith(modules) {
  const load = url => {
    assert.ok(url in modules, `test provides ${url}`);
    return modules[url];
  };
  return {
    defineESModuleGetters(target, map) {
      for (const [name, url] of Object.entries(map)) {
        Object.defineProperty(target, name, {
          get: () => load(url)[name],
          configurable: true,
        });
      }
    },
    defineLazyGetter(target, name, getter) {
      Object.defineProperty(target, name, { get: getter, configurable: true });
    },
    importESModule: load,
  };
}

function loadModule(relativePath, globals, replacements = []) {
  let source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
  source = source.replace(/^import [\s\S]*?;\n/gm, "");
  for (const [from, to] of replacements) {
    assert.ok(source.includes(from), `source still contains ${from}`);
    source = source.replace(from, to);
  }
  const context = vm.createContext({ console, ...globals });
  vm.runInContext(source, context);
  return context;
}

function storeHarness({ file, writeFails = false } = {}) {
  const writes = [];
  const moved = [];
  const notifications = [];
  const timers = [];
  const windows = [];
  const startup = { shuttingDown: false };
  const context = loadModule(
    "../ZenTabSnoozeStore.sys.mjs",
    {
      ...model,
      ChromeUtils: {
        defineESModuleGetters(target) {
          Object.assign(target, {
            AsyncShutdown: { profileBeforeChange: { addBlocker() {} } },
            BrowserWindowTracker: { orderedWindows: windows },
            PrivateBrowsingUtils: { isWindowPrivate: win => !!win.private },
            setTimeout: (callback, delay) => {
              timers.push(delay);
              return timers.length;
            },
            clearTimeout() {},
          });
        },
      },
      PathUtils: {
        profileDir: "/profile",
        join: (...parts) => parts.join("/"),
      },
      IOUtils: {
        async readJSON() {
          if (file === undefined) {
            throw Object.assign(new Error("missing"), {
              name: "NotFoundError",
            });
          }
          if (file instanceof Error) {
            throw file;
          }
          return JSON.parse(JSON.stringify(file));
        },
        async writeJSON(path, data, options) {
          if (writeFails) {
            throw new Error("disk full");
          }
          writes.push({
            path,
            data: JSON.parse(JSON.stringify(data)),
            options,
          });
        },
        async move(from, to) {
          moved.push([from, to]);
        },
      },
      Services: {
        startup,
        obs: {
          addObserver() {},
          notifyObservers: (_subject, topic) => notifications.push(topic),
        },
      },
    },
    [
      ["export const CHANGED_TOPIC", "const CHANGED_TOPIC"],
      ["export const ZenTabSnoozeStore =", "globalThis.ZenTabSnoozeStore ="],
    ]
  );
  return {
    store: context.ZenTabSnoozeStore,
    writes,
    moved,
    notifications,
    timers,
    windows,
    startup,
  };
}

function settle() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

function fakeWindow({ synced = true, isPrivate = false, reopen } = {}) {
  const restored = [];
  return {
    closed: false,
    private: isPrivate,
    gZenWorkspaces: { privateWindowOrDisabled: !synced },
    restored,
    gZenTabSnooze: {
      ready: true,
      restoreEntries(entries, options) {
        restored.push({ ids: entries.map(item => item.id), options });
        return reopen ? reopen(entries) : entries.map(item => item.id);
      },
    },
  };
}

test("the store starts empty without a file and keeps a corrupt file aside", async () => {
  const missing = storeHarness();
  same(await missing.store.getEntries(), []);
  same(missing.moved, []);

  const corrupt = storeHarness({ file: new SyntaxError("bad JSON") });
  same(await corrupt.store.getEntries(), []);
  same(corrupt.moved, [
    [
      "/profile/zen-snoozed-tabs.json",
      "/profile/zen-snoozed-tabs.json.corrupt",
    ],
  ]);
});

test("added tabs are written atomically and a failed write rolls them back", async () => {
  const ok = storeHarness();
  await ok.store.add([entry({ wakeAt: Date.now() + 60_000 })]);
  assert.equal(ok.writes.length, 1);
  assert.equal(ok.writes[0].path, "/profile/zen-snoozed-tabs.json");
  same(ok.writes[0].options, {
    tmpPath: "/profile/zen-snoozed-tabs.json.tmp",
  });
  assert.equal(ok.writes[0].data.version, 1);
  same(
    ok.writes[0].data.tabs.map(item => item.id),
    ["a"]
  );
  assert.ok(ok.notifications.includes("zen-snoozed-tabs-changed"));

  const failing = storeHarness({ writeFails: true });
  await assert.rejects(failing.store.add([entry()]), /disk full/);
  same(
    await failing.store.getEntries(),
    [],
    "tabs that stay open are not also snoozed"
  );
});

test("the wake timer never waits longer than ten minutes", async () => {
  const harness = storeHarness({
    file: { version: 1, tabs: [entry({ wakeAt: Date.now() + 86_400_000 })] },
  });
  await harness.store.init();
  same(harness.timers, [10 * 60 * 1000]);
});

test("overdue tabs reopen in a ready synced window once one exists", async () => {
  const harness = storeHarness({
    file: {
      version: 1,
      tabs: [
        entry({ id: "due", wakeAt: 5 }),
        entry({ id: "future", wakeAt: Date.now() + 60_000 }),
        entry({ id: "saved", wakeAt: null }),
      ],
    },
  });
  const privateWindow = fakeWindow({ isPrivate: true });
  const unsynced = fakeWindow({ synced: false });
  const synced = fakeWindow();
  harness.windows.push(privateWindow, unsynced, synced);

  harness.store.windowReady();
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));

  same(privateWindow.restored, []);
  same(unsynced.restored, []);
  same(synced.restored, [{ ids: ["due"], options: { select: false } }]);
  same(
    (await harness.store.getEntries()).map(item => item.id),
    ["future", "saved"]
  );
  same(
    harness.writes.at(-1).data.tabs.map(item => item.id),
    ["future", "saved"]
  );
});

test("due tabs that cannot reopen yet are retried later, not in a loop", async () => {
  const harness = storeHarness({
    file: { version: 1, tabs: [entry({ id: "due", wakeAt: 5 })] },
  });
  harness.store.windowReady();
  await settle();
  same(
    harness.timers,
    [0, 10 * 60 * 1000],
    "tried at once on load, then retried in ten minutes instead of at once"
  );

  const win = fakeWindow();
  harness.windows.push(win);
  harness.store.windowReady();
  await settle();
  await settle();
  same(win.restored, [{ ids: ["due"], options: { select: false } }]);
  same(await harness.store.getEntries(), []);
});

test("nothing wakes while the application shuts down", async () => {
  const harness = storeHarness({
    file: { version: 1, tabs: [entry({ id: "due", wakeAt: 5 })] },
  });
  const win = fakeWindow();
  harness.windows.push(win);
  harness.startup.shuttingDown = true;
  harness.store.windowReady();
  await settle();
  same(win.restored, []);
  same(
    (await harness.store.getEntries()).map(item => item.id),
    ["due"]
  );
});

test("waking keeps entries the window could not reopen", async () => {
  const harness = storeHarness({
    file: { version: 1, tabs: [entry({ id: "a" }), entry({ id: "b" })] },
  });
  await harness.store.init();
  const win = fakeWindow({ reopen: () => ["b"] });
  assert.equal(
    await harness.store.wake(["a", "b"], { window: win, select: true }),
    true
  );
  same(win.restored, [{ ids: ["a", "b"], options: { select: true } }]);
  same(
    (await harness.store.getEntries()).map(item => item.id),
    ["a"]
  );
  await harness.store.remove(["a"]);
  same(await harness.store.getEntries(), []);
});

// Window side: reopening tabs where they came from.

function windowHarness({
  spaces = ["space-1", "active"],
  folder = null,
  windows = [],
  libraryEnabled = true,
} = {}) {
  const calls = [];
  const tabs = [];
  const toasts = [];
  const stored = [];
  const gBrowser = {
    addTrustedTab(url, options) {
      const tab = {
        url,
        options,
        pinned: false,
        // Like Zen, an unloaded tab gets no space of its own until its
        // browser is inserted; moveTabToWorkspace() doesn't set one either
        // when the tab is already in that space's container.
        setAttribute: (name, value) =>
          calls.push(["setAttribute", name, value]),
      };
      tabs.push(tab);
      calls.push(["addTrustedTab", url]);
      return tab;
    },
    _setTabLabel: (tab, title, options) =>
      calls.push(["_setTabLabel", title, options]),
    setIcon: (tab, icon) => calls.push(["setIcon", icon]),
    pinTab: tab => {
      tab.pinned = true;
      calls.push(["pinTab"]);
    },
    getIcon: () => null,
    removeTabs: closing => calls.push(["removeTabs", closing.length]),
    selectedTab: null,
  };
  const context = loadModule("../ZenTabSnooze.mjs", {
    nsZenDOMOperatedFeature: class {},
    ChromeUtils: chromeUtilsWith({
      "resource:///modules/zen/ZenTabSnoozeModel.sys.mjs": model,
      "resource:///modules/zen/ZenTabSnoozeStore.sys.mjs": {
        ZenTabSnoozeStore: {
          add: async entries => stored.push(...entries),
        },
      },
      "resource://gre/modules/ContextualIdentityService.sys.mjs": {
        ContextualIdentityService: {
          getPublicIdentityFromId: id =>
            id === 2 ? { userContextId: 2 } : null,
        },
      },
    }),
    window: {},
    Services: {
      uuid: { generateUUID: () => "{0000-snoozed}" },
      // Shows which options each part was formatted with.
      intl: {
        DateTimeFormat: class {
          constructor(locale, options) {
            this.options = options;
          }
          format() {
            return `<${Object.keys(this.options).join("+")}>`;
          }
        },
      },
      wm: { getEnumerator: () => windows },
      prefs: {
        getBoolPref: name => {
          assert.equal(name, "zen.library.enabled");
          return libraryEnabled;
        },
      },
    },
    PrivateBrowsingUtils: { isWindowPrivate: () => false },
    URL,
    document: { getElementById: id => (folder?.id === id ? folder : null) },
    gBrowser,
    gZenWorkspaces: {
      privateWindowOrDisabled: false,
      workspaceEnabled: true,
      activeWorkspace: "active",
      getWorkspaceFromId: id => (spaces.includes(id) ? { uuid: id } : null),
      moveTabToWorkspace: (tab, id) => calls.push(["moveTabToWorkspace", id]),
    },
    gZenUIManager: {
      showToast: (id, options) => toasts.push([id, options.l10nArgs]),
    },
  });
  return {
    snooze: context.window.gZenTabSnooze,
    calls,
    tabs,
    toasts,
    stored,
    gBrowser,
  };
}

function openTab({ group = null, pinned = false } = {}) {
  return {
    group,
    pinned,
    label: "Example",
    userContextId: 0,
    closing: false,
    isConnected: true,
    linkedBrowser: { currentURI: { spec: "https://example.com/" } },
    hasAttribute: () => false,
    getAttribute: name => (name === "zen-workspace-id" ? "space-1" : null),
  };
}

test("a woken tab reopens unloaded in its space and folder, pinned as before", () => {
  const folder = {
    id: "folder-1",
    isZenFolder: true,
    isLiveFolder: false,
    getAttribute: name => (name === "zen-workspace-id" ? "space-1" : null),
    addTabs: tabs => harness.calls.push(["addTabs", tabs.length]),
  };
  const harness = windowHarness({ folder });
  const ids = harness.snooze.restoreEntries([
    entry({
      folderId: "folder-1",
      pinned: true,
      icon: "data:image/png;base64,AAAA",
      userContextId: 2,
    }),
  ]);
  same(ids, ["a"]);
  same(harness.tabs[0].options, {
    createLazyBrowser: true,
    lazyTabTitle: "Example",
    inBackground: true,
    skipAnimation: true,
    skipRoute: true,
    userContextId: 2,
  });
  same(harness.calls, [
    ["addTrustedTab", "https://example.com/"],
    [
      "_setTabLabel",
      "Example",
      { isContentTitle: true, _zenChangeLabelFlag: true },
    ],
    ["setIcon", "data:image/png;base64,AAAA"],
    ["setAttribute", "zen-workspace-id", "space-1"],
    ["pinTab"],
    ["moveTabToWorkspace", "space-1"],
    ["addTabs", 1],
  ]);
  assert.equal(harness.gBrowser.selectedTab, null, "focus is not stolen");
  same(harness.toasts, [
    ["zen-tab-snooze-woke-toast", { count: 1, title: "Example" }],
  ]);
});

test("a deleted space, folder or container falls back without losing the tab", () => {
  const harness = windowHarness({ spaces: ["active"] });
  const ids = harness.snooze.restoreEntries(
    [entry({ workspaceId: "gone", folderId: "gone-folder", userContextId: 7 })],
    { select: true }
  );
  same(ids, ["a"]);
  assert.equal(harness.tabs[0].options.userContextId, 0);
  same(harness.calls, [
    ["addTrustedTab", "https://example.com/"],
    [
      "_setTabLabel",
      "Example",
      { isContentTitle: true, _zenChangeLabelFlag: true },
    ],
    ["setAttribute", "zen-workspace-id", "active"],
    ["moveTabToWorkspace", "active"],
  ]);
  assert.equal(harness.gBrowser.selectedTab, harness.tabs[0]);
  same(harness.toasts, [], "a chosen tab needs no announcement");
});

test("a folder that moved to another space is not reused", () => {
  const folder = {
    id: "folder-1",
    isZenFolder: true,
    isLiveFolder: false,
    getAttribute: () => "other-space",
    addTabs: () => assert.fail("must not join a folder in another space"),
  };
  const harness = windowHarness({ folder });
  same(harness.snooze.restoreEntries([entry({ folderId: "folder-1" })]), ["a"]);
});

test("a tab that opened but could not be placed counts as reopened", () => {
  const harness = windowHarness();
  harness.gBrowser.pinTab = () => {
    throw new Error("broken");
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    same(harness.snooze.restoreEntries([entry({ pinned: true })]), ["a"]);
  } finally {
    console.error = originalError;
  }
  assert.equal(harness.tabs.length, 1, "it is not opened again later");
});

test("a tab that fails to open stays snoozed", () => {
  const harness = windowHarness();
  harness.gBrowser.addTrustedTab = () => null;
  same(harness.snooze.restoreEntries([entry()]), []);
  same(harness.toasts, []);
});

test("a tab snoozed from a split view keeps the folder the split is in", async () => {
  const folder = { id: "folder-1", isZenFolder: true, isLiveFolder: false };
  const split = {
    isZenFolder: false,
    group: folder,
    hasAttribute: name => name === "split-view-group",
  };
  const harness = windowHarness();
  await harness.snooze.snoozeTabs(
    [openTab({ group: split, pinned: true })],
    "until-reopened"
  );
  same(
    harness.stored.map(item => [item.folderId, item.pinned]),
    [["folder-1", true]]
  );

  const loose = windowHarness();
  await loose.snooze.snoozeTabs(
    [openTab({ group: { ...split, group: null } })],
    "until-reopened"
  );
  same(
    loose.stored.map(item => item.folderId),
    [null],
    "a split outside any folder"
  );
});

test("a synced tab shown in another window is snoozed with that window's page", async () => {
  // With window sync, only the window showing a tab holds its page; the
  // other windows' copies of the tab have about:blank.
  const shown = { ...openTab(), id: "sync-1", _zenContentsVisible: true };
  const copy = {
    ...openTab(),
    id: "sync-1",
    linkedBrowser: { currentURI: { spec: "about:blank" } },
  };
  const harness = windowHarness({
    windows: [
      { closed: false, document: { getElementById: () => copy } },
      { closed: false, document: { getElementById: () => shown } },
    ],
  });
  assert.equal(harness.snooze.canSnooze(copy), true);
  await harness.snooze.snoozeTabs([copy], "until-reopened");
  same(
    harness.stored.map(item => item.url),
    ["https://example.com/"]
  );
  same(harness.calls.at(-1), ["removeTabs", 1]);
});

test("a page told to stay open is neither closed nor snoozed", async () => {
  const prompts = [];
  const page = (url, { quiet, stays = false }) => ({
    ...openTab(),
    linkedBrowser: {
      currentURI: { spec: url },
      isRemoteBrowser: true,
      frameLoader: {},
      hasBeforeUnload: quiet !== undefined,
      async asyncPermitUnload(action) {
        if (action === "dontUnload") {
          return { permitUnload: quiet };
        }
        prompts.push(url);
        return { permitUnload: !stays };
      },
    },
  });
  const plain = page("https://example.com/plain", {});
  const silent = page("https://example.com/silent", { quiet: true });
  const leave = page("https://example.com/leave", { quiet: false });
  const stay = page("https://example.com/stay", { quiet: false, stays: true });
  const harness = windowHarness();
  let removed = null;
  harness.gBrowser.removeTabs = (tabs, options) => {
    removed = { tabs, options };
  };

  await harness.snooze.snoozeTabs(
    [plain, silent, leave, stay],
    "until-reopened"
  );
  same(prompts, ["https://example.com/leave", "https://example.com/stay"]);
  same(
    harness.stored.map(item => item.url),
    [
      "https://example.com/plain",
      "https://example.com/silent",
      "https://example.com/leave",
    ],
    "the page that stays is not stored"
  );
  assert.deepEqual(removed.tabs, [plain, silent, leave]);
  assert.equal(
    removed.options.skipPermitUnload,
    true,
    "pages are not asked a second time"
  );

  const alone = windowHarness();
  alone.gBrowser.removeTabs = () => assert.fail("nothing to close");
  await alone.snooze.snoozeTabs([stay], "until-reopened");
  same(alone.stored, []);
  same(alone.toasts, [], "no snooze toast when nothing was snoozed");
});

test("every wake time shows its time in the system's time style", () => {
  const { snooze } = windowHarness();
  const now = local(2026, 12, 1, 10, 0).getTime();
  assert.equal(
    snooze.formatWakeTime(local(2026, 12, 1, 13, 0).getTime(), now),
    "<timeStyle>"
  );
  assert.equal(
    snooze.formatWakeTime(local(2026, 12, 2, 9, 0).getTime(), now),
    "<weekday> <timeStyle>"
  );
  assert.equal(
    snooze.formatWakeTime(local(2026, 12, 10, 9, 0).getTime(), now),
    "<dateStyle+timeStyle>"
  );
});

test("save for later needs the Library, where saved tabs are listed", async () => {
  const harness = windowHarness({ libraryEnabled: false });
  await harness.snooze.snoozeTabs([openTab()], "until-reopened");
  same(harness.stored, [], "nothing is saved where it can't be found");
  same(harness.toasts, []);
  assert.equal(harness.snooze.canSaveForLater, false);

  await harness.snooze.snoozeTabs([openTab()], "tomorrow");
  assert.equal(harness.stored.length, 1, "timed snoozes still work");
});

test("an explicit null wake time means save for later", async () => {
  const harness = windowHarness();
  await harness.snooze.snoozeTabs([openTab()], "tomorrow", null);
  same(
    harness.stored.map(item => item.wakeAt),
    [null]
  );
});

test("a menu left open past its time doesn't store a tab that is already due", async () => {
  const harness = windowHarness();
  const before = Date.now();
  await harness.snooze.snoozeTabs([openTab()], "later-today", before - 5000);
  assert.ok(
    harness.stored[0].wakeAt >= before + 60 * 1000,
    "it comes back a minute from now at the earliest"
  );
});

test("the wake toast names an untitled tab by its host", () => {
  const harness = windowHarness();
  harness.snooze.restoreEntries([
    entry({ title: "", url: "https://example.org/page" }),
  ]);
  same(harness.toasts, [
    ["zen-tab-snooze-woke-toast", { count: 1, title: "example.org" }],
  ]);
});
