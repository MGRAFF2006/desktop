/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

function gradientTheme(algorithm, lightness) {
  return {
    type: "gradient",
    gradientColors: [
      {
        c: [120, 40, 200],
        isCustom: false,
        algorithm,
        isPrimary: true,
        lightness,
        position: { x: 10, y: 10 },
        type: "primary",
      },
    ],
    opacity: 0.5,
    texture: 0,
  };
}

add_task(async function test_RenderingAnotherSpaceKeepsTheAlgorithm() {
  await gZenWorkspaces.promiseInitialized;
  const picker = gZenThemePicker;
  const other = {
    uuid: "test-theme-algorithm-other",
    theme: gradientTheme("complementary", 40),
  };

  picker.useAlgo = "analogous";
  picker.invalidateGradientCache(other.uuid);
  const rendered = picker.getGradientForWorkspace(other);

  Assert.ok(rendered.gradient, "The other space's gradient should be built");
  Assert.equal(
    picker.useAlgo,
    "analogous",
    "Rendering another space should leave the edited algorithm alone"
  );

  picker.invalidateGradientCache(other.uuid);
});

add_task(async function test_RemovingSpaceReleasesItsGradient() {
  await gZenWorkspaces.promiseInitialized;
  const space = await gZenWorkspaces.createAndSaveWorkspace(
    "Temporary theme",
    undefined,
    true
  );
  const picker = gZenThemePicker;
  const rendered = picker.getGradientForWorkspace(space);
  Assert.equal(
    picker.getGradientForWorkspace(space),
    rendered,
    "The workspace reuses its cached gradient"
  );
  await gZenWorkspaces.removeWorkspace(space.uuid);
  Assert.notEqual(
    picker.getGradientForWorkspace(space),
    rendered,
    "Removing a workspace drops its cached gradient"
  );
  picker.invalidateGradientCache(space.uuid);
});

add_task(async function test_ThemePreferencesInvalidateCachedGradients() {
  await gZenWorkspaces.promiseInitialized;
  const picker = gZenThemePicker;
  const space = {
    uuid: "test-theme-preferences",
    theme: gradientTheme("complementary", 40),
  };

  for (const [pref, value] of [
    ["zen.theme.use-system-colors", true],
    ["zen.theme.dark-mode-bias", "0.8"],
  ]) {
    const before = picker.getGradientForWorkspace(space);
    Assert.equal(
      picker.getGradientForWorkspace(space),
      before,
      "The gradient is cached while nothing changes"
    );
    await SpecialPowers.pushPrefEnv({ set: [[pref, value]] });
    Assert.notEqual(
      picker.getGradientForWorkspace(space),
      before,
      `Changing ${pref} rebuilds the gradient`
    );
    await SpecialPowers.popPrefEnv();
  }

  picker.invalidateGradientCache(space.uuid);
});
