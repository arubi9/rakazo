import { expect, test } from "@playwright/test";
import { avatarIdentitySeed, avatarPhaseMs } from "@rakazo/core";
import { captureScreenshot } from "../helpers/helpers";

const escapeForRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("photo working avatars show a visible ring while idle avatars only breathe", async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/e2e/fixtures/avatar-motion.html");

  const working = page.locator(".avatar-working");
  await expect(working).toBeVisible();
  await expect(working).toHaveAttribute("data-working", "true");
  const picture = working.locator(".rakazo-bot-avatar-picture");
  const ring = working.locator(".rakazo-bot-avatar-ring");
  await expect(picture).toBeVisible();
  await expect(ring).toHaveCSS("opacity", "1");

  const overflow = await working.evaluate((el) => getComputedStyle(el).overflowX);
  const pictureOverflow = await picture.evaluate((el) => getComputedStyle(el).overflowX);
  const ringAnimation = await ring.evaluate((el: SVGElement) => getComputedStyle(el).animationName);
  const ringColor = await ring.locator("circle").evaluate((el) => getComputedStyle(el).stroke);
  const pictureAnimation = await picture.evaluate((el) => getComputedStyle(el).animationName);
  const workingColor = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--status-working)";
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  expect(overflow).not.toBe("hidden");
  expect(pictureOverflow).toBe("hidden");
  expect(ringAnimation).toBe("rakazo-avatar-spin");
  expect(ringColor).toBe(workingColor);
  expect(pictureAnimation).toBe("rakazo-avatar-breathe");
  const firstPictureTransform = await picture.evaluate((el) => getComputedStyle(el).transform);
  await page.waitForTimeout(300);
  const secondPictureTransform = await picture.evaluate((el) => getComputedStyle(el).transform);
  expect(secondPictureTransform).not.toBe(firstPictureTransform);

  const idle = page.locator(".avatar-idle");
  await expect(idle).toHaveAttribute("data-working", "false");
  // The ring stays mounted while idle, hidden, so starting work fades it in.
  await expect(idle.locator(".rakazo-bot-avatar-ring")).toHaveCSS("opacity", "0");
  // The breath sits on the frame in every state, so starting work never cuts it short.
  await expect(idle).toHaveCSS("animation-name", "rakazo-avatar-rest");
  await expect(working).toHaveCSS("animation-name", "rakazo-avatar-rest");
  // The working pulse stays mounted on an idle picture, paused, so it can settle when work ends.
  await expect(idle.locator(".rakazo-bot-avatar-picture")).toHaveCSS(
    "animation-play-state",
    "paused",
  );
  await captureScreenshot(page, testInfo, "avatar-photo-working-and-idle");
});

test("a photo's ring fades in on the same node when work starts", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/e2e/fixtures/avatar-motion.html");
  const avatar = page.locator(".avatar-photo-toggle");
  const ring = avatar.locator(".rakazo-bot-avatar-ring");
  await expect(avatar).toHaveAttribute("data-working", "false");
  await expect(ring).toHaveCSS("opacity", "0");
  // Remembers the idle ring and listens for its opacity fade before anything changes.
  await ring.evaluate((element) => {
    const probe = window as unknown as { idleRing?: Element; ringFaded?: boolean };
    probe.idleRing = element;
    element.addEventListener("transitionrun", (event) => {
      if ((event as TransitionEvent).propertyName === "opacity") probe.ringFaded = true;
    });
  });
  await avatar.locator("xpath=..").getByRole("button").click();
  await expect(avatar).toHaveAttribute("data-working", "true");
  await expect
    .poll(() =>
      ring.evaluate((element) => {
        const probe = window as unknown as { idleRing?: Element; ringFaded?: boolean };
        return { same: element === probe.idleRing, faded: probe.ringFaded === true };
      }),
    )
    .toEqual({ same: true, faded: true });
  await expect(ring).toHaveCSS("opacity", "1");
});

test("photo avatars hold still with reduced motion and keep their state ring", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/e2e/fixtures/avatar-motion.html");
  const color = (token: string) =>
    page.evaluate((name) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    }, token);
  for (const [example, ring] of [
    [".avatar-working", "--status-working"],
    [".avatar-waiting", "--warning"],
    [".avatar-success", "--success"],
  ] as const) {
    const avatar = page.locator(example);
    await expect(avatar).toBeVisible();
    const still = await avatar.evaluate((element) =>
      element
        .getAnimations({ subtree: true })
        .map((track) => (track as CSSAnimation).animationName),
    );
    expect(still, example).toEqual([]);
    await expect(avatar.locator(".rakazo-bot-avatar-picture")).toHaveCSS("animation-name", "none");
    await expect(avatar.locator(".rakazo-bot-avatar-picture")).toHaveCSS(
      "box-shadow",
      new RegExp(escapeForRegExp(await color(ring))),
    );
  }
  const ring = page.locator(".avatar-working .rakazo-bot-avatar-ring");
  await expect(ring).toBeVisible();
  await expect(ring).toHaveCSS("animation-name", "none");
});

test("photo avatars pause their loops offscreen", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/e2e/fixtures/avatar-motion.html");
  const avatar = page.locator(".avatar-working");
  await expect(avatar).toHaveAttribute("data-paused", "false");
  await avatar.evaluate((element) => {
    element.closest<HTMLElement>(".avatar-example")!.style.marginTop = "2200px";
  });
  await expect(avatar).toHaveAttribute("data-paused", "true");
  expect(
    await avatar.evaluate((element) =>
      element.getAnimations({ subtree: true }).every((track) => track.playState === "paused"),
    ),
  ).toBe(true);
});

test("working studio shapes move their body like organic avatars, with no ring", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/e2e/fixtures/avatar-motion.html");
  const shape = page.locator(".avatar-shape-working");
  await expect(shape).toHaveAttribute("data-working", "true");
  await expect(shape.locator(".rakazo-bot-avatar-ring")).toHaveCount(0);
  await expect(shape.locator(".rakazo-mascot-bob")).toHaveCSS("animation-name", "mascot-bob");
  await expect(shape.locator(".rakazo-mascot-bob")).toHaveCSS("animation-play-state", "running");
});

test("organic avatars breathe and blink while idle, keep their loops through a state change and stop offscreen or hidden", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/e2e/fixtures/avatar-motion.html");
  const avatar = page.locator(".avatar-organic");
  await expect(avatar).toBeVisible();
  const motion = () =>
    avatar.evaluate((svg: SVGSVGElement) =>
      Object.fromEntries(
        svg
          .getAnimations({ subtree: true })
          .filter((track) => track instanceof CSSAnimation)
          .map((track) => [
            (track as CSSAnimation).animationName,
            { state: track.playState, start: Math.round(Number(track.startTime ?? -1)) },
          ]),
      ),
    );
  const playing = async () =>
    Object.fromEntries(Object.entries(await motion()).map(([name, track]) => [name, track.state]));
  // Idle is never static, but loops with nothing to show stay paused.
  await expect(avatar).toHaveAttribute("data-activity", "idle");
  expect(await playing()).toEqual({
    "mascot-breathe": "running",
    "mascot-look": "running",
    "mascot-bob": "paused",
    "mascot-talk": "paused",
    "mascot-scan": "paused",
  });
  // Every copy of a bot breathes on the shared clock, offset by its own phase.
  const offset = await avatar.evaluate(
    (svg: SVGSVGElement, phase: number) => {
      const breathe = svg.getAnimations().find((track) => track instanceof CSSAnimation)!;
      return (Number(breathe.currentTime) - Date.now() - phase) % 4200;
    },
    avatarPhaseMs(avatarIdentitySeed("organic-fixture")),
  );
  const drift = Math.abs(offset);
  expect(Math.min(drift, 4200 - drift)).toBeLessThan(100);

  const before = await motion();
  await avatar.locator("xpath=..").getByRole("button").click();
  await expect(avatar).toHaveAttribute("data-activity", "working");
  await expect(avatar).toHaveAttribute("data-working", "true");
  const working = await motion();
  expect(working["mascot-bob"]?.state).toBe("running");
  // A new state changes how far the loops reach; it never restarts the ones already running.
  expect(working["mascot-breathe"]?.start).toBe(before["mascot-breathe"]?.start);
  expect(working["mascot-look"]?.start).toBe(before["mascot-look"]?.start);

  const stopped = {
    "mascot-breathe": "paused",
    "mascot-look": "paused",
    "mascot-bob": "paused",
    "mascot-talk": "paused",
    "mascot-scan": "paused",
  };
  await avatar.evaluate((svg) => {
    svg.closest<HTMLElement>(".avatar-example")!.style.marginTop = "2200px";
  });
  await expect(avatar).toHaveAttribute("data-paused", "true");
  expect(await playing()).toEqual(stopped);
  await avatar.evaluate((svg) => {
    svg.closest<HTMLElement>(".avatar-example")!.style.marginTop = "0";
  });
  await expect(avatar).toHaveAttribute("data-paused", "false");

  const setHidden = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await setHidden(true);
  await expect(avatar).toHaveAttribute("data-paused", "true");
  expect(await playing()).toEqual(stopped);
  await setHidden(false);
  await expect(avatar).toHaveAttribute("data-paused", "false");
  expect((await playing())["mascot-bob"]).toBe("running");
});
