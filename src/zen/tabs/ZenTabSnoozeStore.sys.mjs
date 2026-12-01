// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Keeps the snoozed tabs of this profile in one local JSON file and reopens
// them when they are due. There is a single store and a single wake timer per
// application; windows only provide the place to reopen tabs in.

import {
  STORE_VERSION,
  cleanEntries,
  cleanEntry,
  dueEntries,
  nextWakeTime,
  sortForDisplay,
} from "resource:///modules/zen/ZenTabSnoozeModel.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  AsyncShutdown: "resource://gre/modules/AsyncShutdown.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const FILE_NAME = "zen-snoozed-tabs.json";
export const CHANGED_TOPIC = "zen-snoozed-tabs-changed";

// Timers can fire late after the computer sleeps, so never wait longer than
// this before looking at the clock again.
const MAX_TIMER_DELAY_MS = 10 * 60 * 1000;

class nsZenTabSnoozeStore {
  /** @type {object[]} */
  #entries = [];
  #loading = null;
  #writing = Promise.resolve();
  #timer = null;
  // Set when due tabs could not be reopened (no ready window, or opening
  // failed), so the timer retries later instead of firing again at once.
  #retryLater = false;

  get path() {
    return PathUtils.join(PathUtils.profileDir, FILE_NAME);
  }

  /**
   * Loads the file once. Every public method waits for this first.
   *
   * @returns {Promise<void>}
   */
  init() {
    this.#loading ??= this.#load();
    return this.#loading;
  }

  async #load() {
    try {
      this.#entries = cleanEntries(await IOUtils.readJSON(this.path));
    } catch (error) {
      if (error.name !== "NotFoundError") {
        // Keep the unreadable file for inspection instead of overwriting it
        // with the next save.
        console.error("ZenTabSnooze: could not read snoozed tabs", error);
        await IOUtils.move(this.path, `${this.path}.corrupt`).catch(() => {});
      }
      this.#entries = [];
    }
    lazy.AsyncShutdown.profileBeforeChange.addBlocker(
      "ZenTabSnooze: saving snoozed tabs",
      () => this.#writing
    );
    Services.obs.addObserver(this, "wake_notification");
    this.#schedule();
  }

  observe(_subject, topic) {
    if (topic === "wake_notification") {
      // The computer woke up: anything due while it slept wakes now.
      this.#wakeDueTabs();
    }
  }

  /**
   * @returns {Promise<object[]>} Snoozed tabs in display order.
   */
  async getEntries() {
    await this.init();
    return sortForDisplay(this.#entries);
  }

  /**
   * Stores tabs to snooze. Resolves once they are safely on disk, so callers
   * close the tabs only after this resolves.
   *
   * @param {object[]} entries
   */
  async add(entries) {
    await this.init();
    const valid = entries.map(cleanEntry).filter(Boolean);
    this.#entries = [...this.#entries, ...valid];
    this.#retryLater = false;
    try {
      await this.#changed();
    } catch (error) {
      // The tabs stay open, so they must not also stay snoozed.
      this.#entries = this.#entries.filter(entry => !valid.includes(entry));
      Services.obs.notifyObservers(null, CHANGED_TOPIC);
      this.#schedule();
      throw error;
    }
  }

  /**
   * Forgets snoozed tabs without reopening them.
   *
   * @param {string[]} ids
   */
  async remove(ids) {
    await this.init();
    this.#entries = this.#entries.filter(entry => !ids.includes(entry.id));
    await this.#changed();
  }

  /**
   * Reopens snoozed tabs now. The tabs open synchronously, before this
   * returns, so callers can wrap it (the Library keeps itself open that way).
   * Only entries already listed by getEntries() can be woken.
   *
   * @param {string[]} ids
   * @param {object} [options]
   * @param {Window} [options.window] - Where to reopen them; the most recent
   *   suitable window otherwise.
   * @param {boolean} [options.select] - Select the first reopened tab.
   * @returns {Promise<boolean>} Whether any tab was reopened.
   */
  wake(ids, { window = null, select = false } = {}) {
    const entries = this.#entries.filter(entry => ids.includes(entry.id));
    return this.#reopen(entries, window ?? this.#targetWindow(), { select });
  }

  /** Called by each window once it can take tabs in. */
  windowReady() {
    this.init().then(() => this.#wakeDueTabs());
  }

  async #reopen(entries, win, { select }) {
    if (!entries.length || !win) {
      return false;
    }
    const reopenedIds = win.gZenTabSnooze.restoreEntries(entries, { select });
    if (!reopenedIds.length) {
      return false;
    }
    this.#entries = this.#entries.filter(
      entry => !reopenedIds.includes(entry.id)
    );
    try {
      await this.#changed();
    } catch (error) {
      // The tabs are open and gone from the list; the next save catches up.
      console.error("ZenTabSnooze: could not save snoozed tabs", error);
    }
    return true;
  }

  async #wakeDueTabs() {
    if (Services.startup.shuttingDown) {
      // A tab opened now would miss the session's last save and be lost.
      return;
    }
    const due = dueEntries(this.#entries, Date.now());
    if (due.length) {
      try {
        await this.#reopen(due, this.#targetWindow(), { select: false });
      } catch (error) {
        console.error("ZenTabSnooze: could not reopen snoozed tabs", error);
      }
    }
    this.#retryLater = dueEntries(this.#entries, Date.now()).length > 0;
    this.#schedule();
  }

  /**
   * The most recently used normal window that has finished starting up.
   * Without one, due tabs wait until a window reports itself ready.
   *
   * @returns {Window|null}
   */
  #targetWindow() {
    const ready = lazy.BrowserWindowTracker.orderedWindows.filter(
      win =>
        !win.closed &&
        win.gZenTabSnooze?.ready &&
        !lazy.PrivateBrowsingUtils.isWindowPrivate(win)
    );
    // Prefer windows that share the synced spaces over blank unsynced ones.
    return (
      ready.find(win => !win.gZenWorkspaces?.privateWindowOrDisabled) ??
      ready[0] ??
      null
    );
  }

  #schedule() {
    if (this.#timer) {
      lazy.clearTimeout(this.#timer);
      this.#timer = null;
    }
    const next = nextWakeTime(this.#entries);
    if (next === null) {
      return;
    }
    let delay = Math.min(Math.max(next - Date.now(), 0), MAX_TIMER_DELAY_MS);
    if (delay === 0 && this.#retryLater) {
      // A window becoming ready or the computer waking retries sooner.
      delay = MAX_TIMER_DELAY_MS;
    }
    this.#timer = lazy.setTimeout(() => {
      this.#timer = null;
      this.#wakeDueTabs();
    }, delay);
  }

  async #changed() {
    this.#schedule();
    Services.obs.notifyObservers(null, CHANGED_TOPIC);
    await this.#save();
  }

  #save() {
    const data = { version: STORE_VERSION, tabs: [...this.#entries] };
    // Writes run one after another so an older list never lands last.
    this.#writing = this.#writing
      .catch(() => {})
      .then(() =>
        IOUtils.writeJSON(this.path, data, { tmpPath: `${this.path}.tmp` })
      );
    return this.#writing;
  }
}

export const ZenTabSnoozeStore = new nsZenTabSnoozeStore();
