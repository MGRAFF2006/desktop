/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// createFolder() keeps upstream's pinned default. The tab context menu opts
// in to flexible folders: ordinary tabs form an ordinary folder and stay
// unpinned, while pinned tabs still form a pinned folder.

async function newFolderFromTabMenu(tab) {
  const menu = document.getElementById("tabContextMenu");
  const shown = BrowserTestUtils.waitForEvent(menu, "popupshown");
  EventUtils.synthesizeMouseAtCenter(tab, { type: "contextmenu" });
  await shown;
  const created = BrowserTestUtils.waitForEvent(window, "TabGroupCreate");
  document.getElementById("zen-context-menu-new-folder").doCommand();
  const hidden = BrowserTestUtils.waitForEvent(menu, "popuphidden");
  menu.hidePopup();
  await hidden;
  const folder = (await created).target;
  // Leave the rename field the menu opens.
  EventUtils.synthesizeKey("KEY_Escape");
  return folder;
}

add_task(async function test_tab_menu_folder_from_ordinary_tab() {
  const tab = await addTabTo(gBrowser);
  ok(!tab.pinned, "Precondition: the tab is ordinary");
  const folder = await newFolderFromTabMenu(tab);
  try {
    is(tab.group, folder, "The tab is in the new folder");
    ok(!tab.pinned, "The tab stays unpinned");
    ok(!folder.pinned, "The folder is ordinary");
    is(
      folder.parentElement,
      gZenWorkspaces.activeWorkspaceElement.tabsContainer,
      "The folder sits among the ordinary tabs"
    );
  } finally {
    await removeFolder(folder);
  }
});

add_task(async function test_tab_menu_folder_from_pinned_tab() {
  const tab = await addTabTo(gBrowser);
  gBrowser.pinTab(tab);
  const folder = await newFolderFromTabMenu(tab);
  try {
    is(tab.group, folder, "The tab is in the new folder");
    ok(tab.pinned, "The tab stays pinned");
    ok(folder.pinned, "The folder is pinned");
    is(
      folder.parentElement,
      gZenWorkspaces.activeWorkspaceElement.pinnedTabsContainer,
      "The folder sits in the pinned section"
    );
  } finally {
    await removeFolder(folder);
  }
});

// A mixed multiselection follows the section of the tab the menu opened on.
// A pinned folder pins the tabs entering it; an ordinary folder keeps every
// tab's own flag, so a pinned tab stays pinned inside it.
async function withMixedSelection(callback) {
  const pinned = await addTabTo(gBrowser);
  gBrowser.pinTab(pinned);
  const ordinary = await addTabTo(gBrowser);
  const original = gBrowser.selectedTab;
  gBrowser.selectedTab = pinned;
  gBrowser.addToMultiSelectedTabs(pinned);
  gBrowser.addToMultiSelectedTabs(ordinary);
  try {
    is(gBrowser.selectedTabs.length, 2, "Precondition: both tabs are selected");
    await callback(pinned, ordinary);
  } finally {
    gBrowser.clearMultiSelectedTabs();
    gBrowser.selectedTab = original;
    for (const tab of [pinned, ordinary]) {
      if (tab.isConnected && !tab.closing) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
  }
}

add_task(async function test_tab_menu_mixed_selection_from_pinned_tab() {
  await withMixedSelection(async (pinned, ordinary) => {
    const folder = await newFolderFromTabMenu(pinned);
    try {
      ok(folder.pinned, "The folder is pinned");
      is(
        folder.parentElement,
        gZenWorkspaces.activeWorkspaceElement.pinnedTabsContainer,
        "The folder sits in the pinned section"
      );
      for (const tab of [pinned, ordinary]) {
        is(tab.group, folder, "Both tabs are in the new folder");
      }
      ok(pinned.pinned, "The pinned tab stays pinned");
      ok(ordinary.pinned, "The ordinary tab is pinned on entering the folder");
    } finally {
      await removeFolder(folder);
    }
  });
});

add_task(async function test_tab_menu_mixed_selection_from_ordinary_tab() {
  await withMixedSelection(async (pinned, ordinary) => {
    const folder = await newFolderFromTabMenu(ordinary);
    try {
      ok(!folder.pinned, "The folder is ordinary");
      is(
        folder.parentElement,
        gZenWorkspaces.activeWorkspaceElement.tabsContainer,
        "The folder sits among the ordinary tabs"
      );
      for (const tab of [pinned, ordinary]) {
        is(tab.group, folder, "Both tabs are in the new folder");
      }
      ok(!ordinary.pinned, "The ordinary tab stays unpinned");
      ok(pinned.pinned, "The pinned tab keeps its own flag");
    } finally {
      await removeFolder(folder);
    }
  });
});
