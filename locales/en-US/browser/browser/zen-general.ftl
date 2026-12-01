# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

zen-panel-ui-current-profile-text = current profile

unified-extensions-description = Extensions are used to bring more extra functionality into { -brand-short-name }.
tab-context-zen-reset-pinned-tab =
    .label =
        { $isEssential ->
            [true] Reset Essential Tab
           *[false] Reset Pinned Tab
        }
    .accesskey = R
tab-context-zen-add-essential =
    .label = Add to Essentials
    .accesskey = E
tab-context-zen-add-essential-badge = { $num } / { $max }
tab-context-zen-remove-essential =
    .label = Remove from Essentials
    .accesskey = R
tab-context-zen-edit-pinned-page =
    .label =
        { $isEssential ->
            [true] Edit Essential URL
           *[false] Edit Pinned URL
        }
    .accesskey = P
tab-context-zen-replace-pinned-url-with-current =
    .label = Replace with Current URL
    .accesskey = C
tab-context-zen-edit-pinned-url =
    .label = Edit…
    .accesskey = E
tab-context-zen-edit-title =
    .label = Change Label…
tab-context-zen-edit-icon =
    .label = Change Icon…

zen-themes-corrupted = Your { -brand-short-name } mods file is corrupted. They have been reset to the default theme.

# note: Do not translate the "<br/>" tags in the following string
zen-new-urlbar-notification = The new URL bar has been enabled, removing the need for new tab pages.<br/><br/>
    Try opening a new tab to see the new URL bar in action!

zen-disable = Disable

pictureinpicture-minimize-btn =
  .aria-label = Minimize
  .tooltip = Minimize

zen-panel-ui-gradient-generator-custom-color = Custom Color

zen-copy-current-url-confirmation = Copied current URL!
zen-copy-current-url-as-markdown-confirmation = Copied current URL as Markdown!

zen-general-cancel-label =
    .label = Cancel
zen-general-confirm =
    .label = Confirm

zen-pinned-tab-replaced = Pinned tab URL has been replaced with the current URL!
zen-pinned-tab-url-edited = Pinned tab URL has been updated!
zen-pinned-tab-url-invalid = That doesn't look like a valid URL.
zen-pinned-tab-edit-url-title = Edit Pinned URL
zen-pinned-tab-edit-url-label = Enter the URL this pinned tab should point to:
zen-tabs-renamed = Tab has been successfully renamed!
zen-background-tab-opened-toast = New background tab opened!
zen-workspace-renamed-toast = Workspace has been successfully renamed!
zen-split-view-limit-toast = Can't add more panels to the split view!
zen-sidebar-drag-collapsed-toast = Sidebar hidden! Use <span>{ $shortcut }</span> to bring the sidebar back.

zen-toggle-compact-mode-button =
    .label = Compact Mode
    .tooltiptext = Toggle Compact Mode

# note: Do not translate the "<br/>" tags in the following string

zen-learn-more-text = Learn More

zen-close-label = Close

zen-singletoolbar-urlbar-placeholder-with-name =
  .placeholder = Search...

zen-icons-picker-emoji =
  .label = Emojis
zen-icons-picker-svg =
  .label = Icons
zen-emojis-picker-search =
  .placeholder = Search emojis

urlbar-search-mode-zen_actions = Actions
zen-site-data-settings = Settings

zen-generic-manage = Manage
zen-generic-more = More
zen-generic-next = Next

zen-essentials-promo-label = Add to Essentials
zen-essentials-promo-sublabel = Keep your favorite tabs just a click away

# These labels will be used for the site data panel settings
zen-site-data-setting-allow = Allowed
zen-site-data-setting-block = Blocked
zen-site-data-protections-enabled = Enabled
zen-site-data-protections-disabled = Disabled
zen-site-data-security-info-extension =
    .label = Extension
zen-site-data-security-info-secure =
    .label = Secure
zen-site-data-security-info-not-secure =
    .label = Not Secure

zen-site-data-manage-addons =
    .label = Manage Extensions
zen-site-data-get-addons =
    .label = Add Extensions
zen-site-data-site-settings =
    .label = All Site Settings


zen-site-data-header-share =
    .tooltiptext = Share This Page
zen-site-data-header-boost =
    .tooltiptext = Create a Boost
zen-site-data-header-reader-mode =
    .tooltiptext = Enter Reader Mode
zen-site-data-header-screenshot =
    .tooltiptext = Take a Screenshot
zen-site-data-header-bookmark =
    .tooltiptext = Bookmark This Page

zen-urlbar-copy-url-button =
  .tooltiptext = Copy URL

zen-site-data-setting-site-protection = Tracking Protection

# Section: Feature callouts

zen-site-data-panel-feature-callout-title = A new home for add-ons, permissions, and more
zen-site-data-panel-feature-callout-subtitle = Click the icon to manage site settings, view security info, access extensions, and perform common actions.

zen-open-link-in-glance =
    .label = Open Link in Glance
    .accesskey = G

zen-sidebar-notification-updated-heading = Update Complete!

# See ZenSidebarNotification.mjs to see how these would be used

zen-sidebar-notification-updated-label = What's new in { -brand-short-name }
zen-sidebar-notification-updated-tooltip =
    .title = View Release Notes
zen-sidebar-notification-donate-label = Support { -brand-short-name }
zen-sidebar-notification-donate-tooltip =
    .title = Donate to the project
zen-sidebar-notification-restart-safe-mode-label = Something broke?
zen-sidebar-notification-restart-safe-mode-tooltip =
    .title = Restart in Safe Mode

zen-window-sync-migration-dialog-title = Keep Your Windows in Sync
zen-window-sync-migration-dialog-message = Zen now syncs windows on the same device, so changes in one window are reflected across the others instantly.
zen-window-sync-migration-dialog-learn-more = Learn More
zen-window-sync-migration-dialog-accept = Got It

zen-appmenu-new-blank-window =
    .label = New Blank Window


# This controls native decoder output for every tab, not only this media card.
zen-media-gain-label = Media volume — all tabs
zen-media-gain-slider =
    .aria-label = Media volume for all tabs
zen-media-gain-value = { $percent }%
zen-media-gain-reset =
    .label = Reset
    .tooltiptext = Restore 100% media volume in all tabs
zen-media-gain-help = Audio and video playback only; excludes Web Audio and calls. Saved for this browser. Boosting can distort loud audio.

## Fire button: burns browsing data, except for fireproof sites.
## $site (String) - A site such as "example.com"

zen-fire-button =
    .label = Burn Data
    .tooltiptext = Burn browsing data, except for fireproof sites
# Shown on the Fire button, which is disabled, while a burn runs.
zen-fire-button-burning =
    .label = Burning…
    .tooltiptext = Burning browsing data…
zen-fire-confirm-title = Burn browsing data?
zen-fire-confirm-accept = Burn Data
# $closeCount (Number) - Tabs that will close
# $unloadCount (Number) - Pinned tabs and Essentials that will be unloaded
# $fireproofCount (Number) - Fireproof sites
# $fireproofSites (String) - The fireproof sites, as a list
zen-fire-confirm-message =
    For every site that isn’t fireproof, this clears:
    • Cookies and site data, so you’ll be signed out
    • Browsing history and recently closed tabs, and any recently closed window that includes one of these sites, with all its tabs
    • { $closeCount ->
        [0] No open tabs need to close
        [one] 1 open tab, which closes without saving changes
       *[other] { $closeCount } open tabs, which close without saving changes
    }
    • { $unloadCount ->
        [0] No pinned tabs or Essentials need to unload
        [one] The page in 1 pinned tab or Essential; the tab stays, unloaded
       *[other] The pages in { $unloadCount } pinned tabs and Essentials; the tabs stay, unloaded
    }
    Cached files are cleared for every site.

    Kept:
    • { $fireproofCount ->
        [0] Fireproof sites: none yet. Mark a site fireproof in its site panel.
       *[other] Fireproof sites’ own cookies, site data and history: { $fireproofSites }
    }
      If a site signs you in through another site, such as a Microsoft or Google sign-in page, mark the sign-in site fireproof too.
    • Passwords, bookmarks, downloads, form history, site permissions and Firefox Sync
    • Tabs, cookies and site data in private windows

    This can’t be undone.
# Ends the list of fireproof sites when not all of them are named.
# $count (Number) - Fireproof sites not named
zen-fire-confirm-more-sites = { $count } more
# $siteCount (Number) - Sites whose data was cleared
zen-fire-burned-toast =
    { $siteCount ->
        [one] Burned data of 1 site
       *[other] Burned data of { $siteCount } sites
    }
zen-fire-burned-partly-toast = Some data couldn’t be burned, or a page refused to close. The Browser Console lists what was left.
zen-site-fireproof = Fire button
zen-site-fireproof-toggle =
    .label = Fireproof this site
zen-site-fireproof-description-off = Burning data signs you out of { $site }.
zen-site-fireproof-description-on = Burning data keeps the cookies and site data of { $site }. If it signs you in through another site, mark the sign-in site fireproof too.
