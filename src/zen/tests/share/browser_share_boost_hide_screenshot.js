/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Menu checkboxes show a checkmark whenever the `checked` attribute exists,
// whatever its value, so "Hide screenshot" must drop the attribute when the
// screenshot is shown again.
add_task(async function test_hide_screenshot_checkmark_follows_the_state() {
  const domain = "example.com";
  const boost = gZenBoostsManager.createNewBoost(domain);
  await BrowserTestUtils.withNewTab(`https://${domain}/`, async browser => {
    const closed = gZenBoostsManager.shareBoost(window, boost, browser);
    let dialogWin;
    await TestUtils.waitForCondition(() => {
      dialogWin = gDialogBox.dialog?._frame?.contentWindow;
      return dialogWin?.shareDialog;
    }, "The boost share dialog is open");
    try {
      const item = dialogWin.document.getElementById("zbs-hide-screenshot");
      ok(!item.hasAttribute("checked"), "No checkmark while it is shown");

      item.doCommand();
      ok(dialogWin.shareDialog.hideScreenshot, "The screenshot is hidden");
      ok(item.hasAttribute("checked"), "The checkmark appears");

      item.doCommand();
      ok(!dialogWin.shareDialog.hideScreenshot, "The screenshot is shown");
      ok(!item.hasAttribute("checked"), "The checkmark disappears again");
    } finally {
      dialogWin.close();
      await closed;
      gZenBoostsManager.deleteBoost(boost);
    }
  });
});
