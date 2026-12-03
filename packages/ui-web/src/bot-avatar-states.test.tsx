// @vitest-environment jsdom
import type { LogoAvatarActivity } from "@rakazo/core";
import { createLogoAvatarActivityStore } from "@rakazo/core";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotAvatar } from "./bot-avatar.js";
import { BotAvatarActivityProvider } from "./bot-avatar-activity.js";

const STATES: LogoAvatarActivity[] = [
  "idle",
  "listening",
  "thinking",
  "talking",
  "working",
  "reading",
  "writing",
  "computer",
  "waiting",
  "success",
  "error",
];
const PHOTO = "data:image/png;base64,iVBORw0KGgo=";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const render = (node: ReactNode) => {
  act(() => root.render(node));
  return container;
};

describe("BotAvatar keeps rendering every kind of avatar in every state", () => {
  it.each(STATES)("draws the default organic body while %s", (activity) => {
    const avatar = render(<BotAvatar color="#8B5CF6" identity="maya" activity={activity} />);
    const svg = avatar.querySelector("svg.rakazo-organic-avatar");
    expect(svg?.getAttribute("data-activity")).toBe(activity);
    expect(svg?.querySelector(".rakazo-mascot-avatar-body")?.getAttribute("d")).toMatch(/^M/);
    expect(svg?.querySelectorAll(".rakazo-mascot-avatar-eyes rect")).toHaveLength(2);
  });

  it.each(STATES)("draws an Avatar Studio shape while %s", (activity) => {
    const avatar = render(
      <BotAvatar color="#22C55E::shape_2" identity="maya" activity={activity} />,
    );
    const svg = avatar.querySelector("svg.rakazo-shape-avatar");
    expect(svg?.getAttribute("data-activity")).toBe(activity);
    expect(svg?.querySelector(".rakazo-mascot-avatar-body")?.getAttribute("d")).toMatch(/^M/);
    expect(svg?.querySelectorAll(".rakazo-mascot-avatar-eyes rect")).toHaveLength(2);
  });

  it.each(STATES)("draws the Rakazo logo while %s", (activity) => {
    const avatar = render(
      <BotAvatar color="#F97316" avatarSet="rakazo" identity="maya" activity={activity} />,
    );
    const svg = avatar.querySelector("svg.rakazo-logo-avatar");
    expect(svg?.getAttribute("data-vector-body")).toBe("true");
    expect(svg?.querySelectorAll(".logo-avatar-eye")).toHaveLength(2);
  });

  it.each(STATES)("keeps an uploaded picture exactly as uploaded while %s", (activity) => {
    const avatar = render(<BotAvatar color={PHOTO} identity="maya" activity={activity} />);
    const images = avatar.querySelectorAll("img");
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute("src")).toBe(PHOTO);
    expect(avatar.querySelector(".rakazo-bot-avatar")?.getAttribute("data-activity")).toBe(
      activity,
    );
    expect(avatar.querySelector(".rakazo-mascot-avatar")).toBeNull();
  });

  it.each(["#8B5CF6", "#22C55E::shape_2", PHOTO])(
    "survives an unknown activity and status for %s",
    (color) => {
      const avatar = render(
        <>
          <BotAvatar
            color={color}
            identity="maya"
            activity={"dancing" as LogoAvatarActivity}
            size={36}
          />
          <BotAvatar color={color} identity="maya" status="definitely-not-a-status" size={20} />
          <BotAvatar color={color} avatarSet="rakazo" identity="maya" status="" size={36} />
        </>,
      );
      expect(avatar.children).toHaveLength(3);
    },
  );

  it("shows the state a live run reports, with talking while a reply streams", () => {
    const store = createLogoAvatarActivityStore();
    const avatar = render(
      <BotAvatarActivityProvider source={store}>
        <BotAvatar color="#8B5CF6" identity="maya" />
        <BotAvatar color={PHOTO} identity="maya" />
      </BotAvatarActivityProvider>,
    );
    const shown = () =>
      [...avatar.querySelectorAll("[data-activity]")].map((node) =>
        node.getAttribute("data-activity"),
      );
    expect(shown()).toEqual(["idle", "idle"]);
    const event = (seq: number, type: string, payload: Record<string, unknown> = {}) => ({
      threadId: "thread",
      botId: "maya",
      runId: "run",
      seq,
      type,
      payload,
    });
    act(() => store.apply("chat", event(1, "run.started", { trigger: "user" })));
    expect(shown()).toEqual(["working", "working"]);
    act(() => store.apply("chat", event(2, "thread.progress", { streaming: true, delta: "Hi" })));
    expect(shown()).toEqual(["talking", "talking"]);
  });
});
