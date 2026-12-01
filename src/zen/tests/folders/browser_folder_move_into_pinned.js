/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// As upstream, an ordinary tab that enters a pinned folder becomes pinned.
// Reordering a tab already inside the folder keeps its own pin flag.

function dropOn(item, target, before = false) {
  const handler = gBrowser.tabContainer.tabDragAndDrop;
  item._dragData = {
    dropElement: target,
    dropBefore: before,
    movingTabs: [item],
  };
  try {
    return handler._handleFolderDrop({
      dataTransfer: { mozGetDataAt: () => item },
    });
  } finally {
    delete item._dragData;
  }
}

async function withPinnedFolder(callback) {
  const pinned = await addTabTo(gBrowser);
  const folder = gZenFolders.createFolder([pinned], {
    label: "pinned target",
    renameFolder: false,
  });
  const tabs = [pinned];
  try {
    ok(folder.pinned && pinned.pinned, "Precondition: a pinned folder");
    await callback(folder, tabs);
  } finally {
    await removeFolder(folder);
    for (const tab of tabs) {
      if (tab.isConnected && !tab.closing) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
  }
}

add_task(async function test_move_to_folder_menu_pins_ordinary_tab() {
  await withPinnedFolder(async (folder, tabs) => {
    const tab = await addTabTo(gBrowser);
    tabs.push(tab);
    ok(!tab.pinned, "Precondition: the tab is ordinary");

    const menu = document.getElementById("tabContextMenu");
    const shown = BrowserTestUtils.waitForEvent(menu, "popupshown");
    EventUtils.synthesizeMouseAtCenter(tab, { type: "contextmenu" });
    await shown;
    const moveMenu = document.getElementById("context_zenMoveToFolder");
    const subShown = BrowserTestUtils.waitForEvent(
      moveMenu.menupopup,
      "popupshown"
    );
    moveMenu.openMenu(true);
    await subShown;
    const item = [
      ...moveMenu.querySelectorAll(".context-zen-move-to-folder-item"),
    ].find(menuItem => menuItem._group === folder);
    ok(item, "The pinned folder is offered");
    item.doCommand();
    const hidden = BrowserTestUtils.waitForEvent(menu, "popuphidden");
    menu.hidePopup();
    await hidden;

    is(tab.group, folder, "The tab moved into the folder");
    ok(tab.pinned, "The tab is pinned in the pinned folder");
  });
});

add_task(async function test_drop_onto_pinned_folder_pins_ordinary_tab() {
  await withPinnedFolder(async (folder, tabs) => {
    const tab = await addTabTo(gBrowser);
    tabs.push(tab);
    ok(!tab.pinned, "Precondition: the tab is ordinary");

    ok(dropOn(tab, folder.labelElement), "The folder drop is handled");
    is(tab.group, folder, "The tab dropped into the folder");
    ok(tab.pinned, "The tab is pinned in the pinned folder");
  });
});

add_task(async function test_reorder_inside_pinned_folder_keeps_pin_flag() {
  await withPinnedFolder(async (folder, tabs) => {
    const [pinned] = tabs;
    const ordinary = await addTabTo(gBrowser);
    tabs.push(ordinary);
    // A restored or synced tree may hold an ordinary tab in a pinned folder.
    folder.addTabs([ordinary], null, { preservePinState: true });
    ok(
      ordinary.group === folder && !ordinary.pinned,
      "Precondition: an ordinary tab inside the pinned folder"
    );

    ok(dropOn(ordinary, pinned, true), "The reorder is handled");
    is(ordinary.group, folder, "The tab stays in the folder");
    is(ordinary.nextElementSibling, pinned, "The tab moved before its sibling");
    ok(!ordinary.pinned, "Reordering keeps the tab's own pin flag");
  });
});
