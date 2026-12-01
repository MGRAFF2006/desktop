// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Plain data rules for snoozed tabs: when presets wake, which stored entries
// are valid, and which are due. No browser globals, so node tests can load it.

export const STORE_VERSION = 1;

const HOUR_MS = 60 * 60 * 1000;
const MORNING_HOUR = 9;
const EVENING_HOUR = 18;
const SATURDAY = 6;
const MONDAY = 1;

const SNOOZABLE_PROTOCOLS = ["http:", "https:", "file:", "about:"];
const NOT_SNOOZABLE_URLS = ["about:blank", "about:newtab", "about:home"];

function atLocalTime(date, daysAhead, hour) {
  const result = new Date(date);
  result.setDate(result.getDate() + daysAhead);
  result.setHours(hour, 0, 0, 0);
  return result.getTime();
}

function daysUntil(date, weekday) {
  return (weekday - date.getDay() + 7) % 7 || 7;
}

function sameLocalDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Computes the wake time of each preset in local time.
 *
 * Presets that would not make sense right now are left out: "later today"
 * once three hours from now is tomorrow, "this evening" once the evening is
 * less than an hour away, and any preset waking at the same moment as an
 * earlier one (the weekend on a Friday is just "tomorrow").
 *
 * @param {Date} now
 * @returns {{id: string, wakeAt: number|null}[]} wakeAt is null for
 *   "until reopened", which never wakes by itself.
 */
export function snoozePresets(now) {
  const candidates = [];
  const laterToday = new Date(now.getTime() + 3 * HOUR_MS);
  laterToday.setSeconds(0, 0);
  if (sameLocalDay(laterToday, now)) {
    candidates.push({ id: "later-today", wakeAt: laterToday.getTime() });
  }
  const evening = atLocalTime(now, 0, EVENING_HOUR);
  if (evening - now.getTime() >= HOUR_MS) {
    candidates.push({ id: "this-evening", wakeAt: evening });
  }
  candidates.push({
    id: "tomorrow",
    wakeAt: atLocalTime(now, 1, MORNING_HOUR),
  });
  const day = now.getDay();
  if (day !== SATURDAY && day !== 0) {
    candidates.push({
      id: "weekend",
      wakeAt: atLocalTime(now, daysUntil(now, SATURDAY), MORNING_HOUR),
    });
  }
  candidates.push({
    id: "next-week",
    wakeAt: atLocalTime(now, daysUntil(now, MONDAY), MORNING_HOUR),
  });

  const presets = [];
  for (const candidate of candidates) {
    if (!presets.some(preset => preset.wakeAt === candidate.wakeAt)) {
      presets.push(candidate);
    }
  }
  presets.push({ id: "until-reopened", wakeAt: null });
  return presets;
}

/**
 * @param {string} presetId
 * @param {Date} now
 * @returns {number|null|undefined} The wake time, null for "until reopened",
 *   or undefined when the preset is not offered right now.
 */
export function wakeTimeForPreset(presetId, now) {
  return snoozePresets(now).find(preset => preset.id === presetId)?.wakeAt;
}

/**
 * Whether a page can be closed and reopened later from its address alone.
 * Empty pages have nothing to come back to, and data:, javascript: or
 * privileged addresses must never be reopened from a file on disk.
 *
 * @param {string} url
 * @returns {boolean}
 */
export function isSnoozableURL(url) {
  if (typeof url !== "string" || !url || url.length > 8192) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!SNOOZABLE_PROTOCOLS.includes(parsed.protocol)) {
    return false;
  }
  if (parsed.protocol === "about:") {
    return !NOT_SNOOZABLE_URLS.includes(url.split(/[?#]/)[0]);
  }
  return true;
}

function cleanIcon(icon) {
  if (typeof icon !== "string" || icon.length > 16384) {
    return null;
  }
  return icon.startsWith("data:image/") || icon.startsWith("chrome://")
    ? icon
    : null;
}

function cleanId(value) {
  return typeof value === "string" && value && value.length <= 128
    ? value
    : null;
}

/**
 * Validates one stored snoozed tab, or returns null to drop it.
 *
 * @param {object} value
 * @returns {object|null}
 */
export function cleanEntry(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const id = cleanId(value.id);
  if (!id || !isSnoozableURL(value.url)) {
    return null;
  }
  const wakeAt = Number.isFinite(value.wakeAt) ? value.wakeAt : null;
  return {
    id,
    url: value.url,
    title: typeof value.title === "string" ? value.title.slice(0, 500) : "",
    icon: cleanIcon(value.icon),
    workspaceId: cleanId(value.workspaceId),
    folderId: cleanId(value.folderId),
    pinned: value.pinned === true,
    userContextId:
      Number.isInteger(value.userContextId) && value.userContextId > 0
        ? value.userContextId
        : 0,
    snoozedAt: Number.isFinite(value.snoozedAt) ? value.snoozedAt : 0,
    wakeAt,
  };
}

/**
 * Validates the whole stored file, dropping invalid and duplicate entries.
 *
 * @param {object} value - Parsed JSON, possibly corrupt or from the future.
 * @returns {object[]} The valid entries.
 */
export function cleanEntries(value) {
  const entries = [];
  const seen = new Set();
  for (const item of Array.isArray(value?.tabs) ? value.tabs : []) {
    const entry = cleanEntry(item);
    if (entry && !seen.has(entry.id)) {
      seen.add(entry.id);
      entries.push(entry);
    }
  }
  return entries;
}

/**
 * @param {object[]} entries
 * @param {number} now
 * @returns {object[]} The timed entries whose wake time has come.
 */
export function dueEntries(entries, now) {
  return entries.filter(entry => entry.wakeAt !== null && entry.wakeAt <= now);
}

/**
 * @param {object[]} entries
 * @returns {number|null} The earliest wake time, or null if nothing is timed.
 */
export function nextWakeTime(entries) {
  let next = null;
  for (const entry of entries) {
    if (entry.wakeAt !== null && (next === null || entry.wakeAt < next)) {
      next = entry.wakeAt;
    }
  }
  return next;
}

/**
 * Orders entries for display: the next to wake first, then the tabs saved
 * until reopened, most recently saved first.
 *
 * @param {object[]} entries
 * @returns {object[]} A sorted copy.
 */
export function sortForDisplay(entries) {
  return [...entries].sort((a, b) => {
    if (a.wakeAt !== null && b.wakeAt !== null) {
      return a.wakeAt - b.wakeAt;
    }
    if (a.wakeAt !== null || b.wakeAt !== null) {
      return a.wakeAt === null ? 1 : -1;
    }
    return b.snoozedAt - a.snoozedAt;
  });
}
