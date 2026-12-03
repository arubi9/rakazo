// @vitest-environment jsdom
import type { LogoAvatarActivity } from "@rakazo/core";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BotAvatar } from "./bot-avatar.js";

let root: Root;
let hidden = false;
const accent = { pause: vi.fn(), play: vi.fn(), cancel: vi.fn(), onfinish: null };
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  Element.prototype.animate = vi.fn(() => accent as unknown as Animation);
  for (const control of [accent.pause, accent.play, accent.cancel]) control.mockClear();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (activity: LogoAvatarActivity, size = 36) =>
  act(() =>
    root.render(<BotAvatar color="#8B5CF6" identity="maya" activity={activity} size={size} />),
  );
const setHidden = (value: boolean) =>
  act(() => {
    hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
  });

it("pauses a playing accent while hidden and resumes it when shown", () => {
  show("idle");
  show("working");
  expect(Element.prototype.animate).toHaveBeenCalledTimes(1);
  setHidden(true);
  expect(accent.pause).toHaveBeenCalled();
  setHidden(false);
  expect(accent.play).toHaveBeenCalled();
  expect(accent.cancel).not.toHaveBeenCalled();
});

it("starts no accent while hidden", () => {
  show("idle");
  setHidden(true);
  show("working");
  expect(Element.prototype.animate).not.toHaveBeenCalled();
});

it("cancels a playing accent when the avatar must hold still or goes away", () => {
  show("idle");
  show("success");
  show("success", 20);
  expect(accent.cancel).toHaveBeenCalledTimes(1);
  show("idle", 36);
  show("working");
  expect(Element.prototype.animate).toHaveBeenCalledTimes(2);
  act(() => root.unmount());
  root = createRoot(document.createElement("div"));
  expect(accent.cancel).toHaveBeenCalledTimes(2);
});
