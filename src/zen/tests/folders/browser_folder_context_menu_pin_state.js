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
