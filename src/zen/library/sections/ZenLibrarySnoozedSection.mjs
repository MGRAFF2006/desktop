/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { html, repeat } from "chrome://global/content/vendor/lit.all.mjs";
import { ZenLibrarySearchSection } from "moz-src:///zen/library/sections/ZenLibrarySearchSection.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  CHANGED_TOPIC: "resource:///modules/zen/ZenTabSnoozeStore.sys.mjs",
  ZenTabSnoozeStore: "resource:///modules/zen/ZenTabSnoozeStore.sys.mjs",
});

/**
 * Lists snoozed tabs and tabs saved for later, to reopen or forget them.
 */
export class ZenLibrarySnoozedSection extends ZenLibrarySearchSection {
  static id = "snoozed";
  static label = "library-snoozed-section-title";

  static render(library) {
    return html`
      <zen-library-snoozed-section
        class="zen-library-section"
        data-section="snoozed"
        .library=${library}
      ></zen-library-snoozed-section>
    `;
  }

  /** @type {object[]} */
  #entries = [];
  #observer = { observe: () => this.#refresh() };

  connectedCallback() {
    super.connectedCallback();
    Services.obs.addObserver(this.#observer, lazy.CHANGED_TOPIC);
    this.#refresh();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    Services.obs.removeObserver(this.#observer, lazy.CHANGED_TOPIC);
  }

  async #refresh() {
    this.#entries = await lazy.ZenTabSnoozeStore.getEntries();
    this.requestUpdate();
  }

  get searchPlaceholderL10nId() {
    return "library-snoozed-search-placeholder";
  }

  onSearchChanged() {
    this.requestUpdate();
  }

  #visibleEntries() {
    const query = this.searchQuery.toLowerCase();
    if (!query) {
      return this.#entries;
    }
    return this.#entries.filter(
      entry =>
        entry.title.toLowerCase().includes(query) ||
        entry.url.toLowerCase().includes(query)
    );
  }

  #host(url) {
    try {
      return new URL(url).host || url;
    } catch {
      return url;
    }
  }

  // Actions

  #wake(entry, select) {
    if (select) {
      lazy.ZenTabSnoozeStore.wake([entry.id], { window, select });
      // Opening the tab may already have started closing the library;
      // close() is safe to repeat, while toggle() would open it again.
      this.library.constructor.close();
      return;
    }
    // Opening a tab closes the library unless it is told to stay.
    this.library.keepOpenWhile(() =>
      lazy.ZenTabSnoozeStore.wake([entry.id], { window })
    );
  }

  #forget(entry) {
    lazy.ZenTabSnoozeStore.remove([entry.id]);
  }

  // Rendering

  #renderEntry(entry) {
    const subtitle =
      entry.wakeAt === null
        ? html`<span data-l10n-id="library-snoozed-until-reopened"></span>`
        : html`<span
            data-l10n-id="library-snoozed-wakes"
            data-l10n-args=${JSON.stringify({
              time: gZenTabSnooze.formatWakeTime(entry.wakeAt),
            })}
          ></span>`;
    return html`
      <div
        class="zen-library-row zen-library-snoozed-row"
        @click=${() => this.#wake(entry, true)}
      >
        <img
          class="zen-library-row-icon"
          src=${entry.icon ?? `page-icon:${entry.url}`}
          decoding="async"
          alt=""
        />
        <div class="zen-library-row-text">
          <span class="zen-library-row-title">${entry.title || entry.url}</span>
          <span class="zen-library-row-subtitle"
            >${subtitle} · ${this.#host(entry.url)}</span
          >
        </div>
        <div class="zen-library-row-actions">
          <toolbarbutton
            class="toolbarbutton-1"
            data-l10n-id="library-snoozed-forget-button"
            @click=${event => {
              event.stopPropagation();
              this.#forget(entry);
            }}
          >
            <img
              class="toolbarbutton-icon"
              src="chrome://browser/skin/zen-icons/trash.svg"
              alt=""
            />
          </toolbarbutton>
          <toolbarbutton
            class="toolbarbutton-1"
            data-l10n-id="library-snoozed-wake-button"
            @click=${event => {
              event.stopPropagation();
              this.#wake(entry, false);
            }}
          >
            <img
              class="toolbarbutton-icon"
              src="chrome://browser/skin/zen-icons/u-turn-to-left.svg"
              alt=""
            />
          </toolbarbutton>
        </div>
      </div>
    `;
  }

  renderItems() {
    const entries = this.#visibleEntries();
    if (!entries.length) {
      return html`
        <div
          class="zen-library-empty"
          data-l10n-id=${
            this.searchQuery
              ? "library-snoozed-no-results"
              : "library-snoozed-empty"
          }
        ></div>
      `;
    }
    return html`
      <div class="zen-library-group">
        ${repeat(
          entries,
          entry => entry.id,
          entry => this.#renderEntry(entry)
        )}
      </div>
    `;
  }
}

customElements.define("zen-library-snoozed-section", ZenLibrarySnoozedSection);
