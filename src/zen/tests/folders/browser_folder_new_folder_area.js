/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// "New folder" from the tab strip's context menu and the new-folder command
// create the folder in the section they were used in: ordinary in the
// ordinary tab area, pinned in the pinned or Essentials area.

function newFolders(before) {
  return [...document.querySelectorAll("zen-folder")].filter(
    folder => !before.includes(folder)
  );
}

async function createdBy(action) {
  const before = [...document.querySelectorAll("zen-folder")];
  await action();
  await TestUtils.waitForCondition(
    () => newFolders(before).length === 1,
    "One folder is created"
  );
  return newFolders(before)[0];
}

function leaveRenameField() {
  EventUtils.synthesizeKey("KEY_Escape");
}

async function newFolderFromToolbarMenu(area) {
  const menu = document.getElementById("toolbar-context-menu");
  // A popup's triggerNode is its opening event's target.
  const trigger = new CustomEvent("zen-test-trigger", { bubbles: true });
  area.dispatchEvent(trigger);
  const shown = BrowserTestUtils.waitForEvent(menu, "popupshown");
  menu.openPopup(null, { triggerEvent: trigger, isContextMenu: true });
  await shown;
  is(menu.triggerNode, area, "Precondition: the menu targets the area");
  const folder = await createdBy(() =>
    document.getElementById("zen-context-menu-new-folder-toolbar").doCommand()
  );
  const hidden = BrowserTestUtils.waitForEvent(menu, "popuphidden");
  menu.hidePopup();
  await hidden;
  leaveRenameField();
  return folder;
}

async function newFolderFromCommand() {
  const folder = await createdBy(() =>
    document.getElementById("cmd_zenOpenFolderCreation").doCommand()
  );
  leaveRenameField();
  return folder;
}

function assertOrdinary(folder, description) {
  ok(!folder.pinned, `${description}: the folder is ordinary`);
  is(
    folder.parentElement,
    gZenWorkspaces.activeWorkspaceElement.tabsContainer,
    `${description}: the folder sits among the ordinary tabs`
  );
}

function assertPinned(folder, description) {
  ok(folder.pinned, `${description}: the folder is pinned`);
  is(
    folder.parentElement,
    gZenWorkspaces.activeWorkspaceElement.pinnedTabsContainer,
    `${description}: the folder sits in the pinned section`
  );
}

add_task(async function test_toolbar_menu_in_ordinary_area() {
  const workspace = gZenWorkspaces.activeWorkspaceElement;
  for (const [name, area] of [
    ["ordinary tab rows", workspace.tabsContainer],
    [
      "empty space below tabs",
      workspace.querySelector(".zen-workspace-empty-space"),
    ],
  ]) {
    const folder = await newFolderFromToolbarMenu(area);
    try {
      assertOrdinary(folder, name);
    } finally {
      await removeFolder(folder);
    }
  }
});

add_task(async function test_toolbar_menu_in_pinned_area() {
  for (const [name, area] of [
    [
      "pinned section",
      gZenWorkspaces.activeWorkspaceElement.pinnedTabsContainer,
    ],
    ["Essentials", gZenWorkspaces.getEssentialsSection(0)],
  ]) {
    const folder = await newFolderFromToolbarMenu(area);
    try {
      assertPinned(folder, name);
    } finally {
      await removeFolder(folder);
    }
  }
});

add_task(async function test_command_follows_selected_tab_section() {
  const original = gBrowser.selectedTab;
  const tab = await addTabTo(gBrowser);
  try {
    gBrowser.selectedTab = tab;
    let folder = await newFolderFromCommand();
    try {
      assertOrdinary(folder, "Ordinary tab selected");
      ok(!tab.pinned, "The selected tab is not pinned");
    } finally {
      await removeFolder(folder);
    }

    gBrowser.pinTab(tab);
    gBrowser.selectedTab = tab;
    folder = await newFolderFromCommand();
    try {
      assertPinned(folder, "Pinned tab selected");
    } finally {
      await removeFolder(folder);
    }
  } finally {
    gBrowser.selectedTab = original;
    await BrowserTestUtils.removeTab(tab);
  }
});
