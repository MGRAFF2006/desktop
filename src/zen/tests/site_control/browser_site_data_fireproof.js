/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { ZenFire, FIREPROOF_PERMISSION } = ChromeUtils.importESModule(
  "resource:///modules/zen/ZenFire.sys.mjs"
);

add_task(async function test_site_panel_toggles_fireproof() {
  registerCleanupFunction(() =>
    Services.perms.removeByType(FIREPROOF_PERMISSION)
  );
  await BrowserTestUtils.withNewTab(HTTPS_PAGE, async () => {
    await openSiteDataPanel();
    ok(
      !document.getElementById("zen-site-fireproof").hidden,
      "Websites show the fireproof section"
    );
    const toggle = document.getElementById("zen-site-data-fireproof");
    isnot(toggle.getAttribute("checked"), "true", "Not fireproof yet");

    EventUtils.synthesizeMouseAtCenter(toggle, {});
    ok(ZenFire.isFireproof("example.com"), "The click marks the site");
    is(toggle.getAttribute("checked"), "true", "The toggle shows it");

    EventUtils.synthesizeMouseAtCenter(toggle, {});
    ok(!ZenFire.isFireproof("example.com"), "A second click removes it");
    await closeSiteDataPanel();
  });
});
