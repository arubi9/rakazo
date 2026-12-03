// @vitest-environment jsdom
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { webLogoAvatarActivity } from "../../../lib/bots/logo-avatar-activity";
import { COMPOSER_LISTENING_MS, useComposerListening } from "./use-composer-listening";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

function Probe({ botId, draft }: { botId?: string; draft: string }) {
  useComposerListening(botId, draft);
  return null;
}
const type = (draft: string, botId: string | null = "bot-a") =>
  act(() => root.render(createElement(Probe, { botId: botId ?? undefined, draft })));
const shown = () => webLogoAvatarActivity.getActivity("bot-a");

it("listens from the first keystroke until a pause after the last one", () => {
  type("");
  expect(shown()).toBe("idle");
  type("H");
  expect(shown()).toBe("listening");
  act(() => vi.advanceTimersByTime(COMPOSER_LISTENING_MS - 1));
  type("Hi");
  act(() => vi.advanceTimersByTime(COMPOSER_LISTENING_MS - 1));
  expect(shown()).toBe("listening");
  act(() => vi.advanceTimersByTime(1));
  expect(shown()).toBe("idle");
});

it("stops when the draft is sent or cleared, and when the chat closes", () => {
  type("");
  type("Hi");
  type("");
  expect(shown()).toBe("idle");
  type("Hi again");
  expect(shown()).toBe("listening");
  act(() => root.unmount());
  root = createRoot(document.createElement("div"));
  expect(shown()).toBe("idle");
});

it("does not listen to a restored draft, or in a group with no single listener", () => {
  type("A draft saved earlier");
  expect(shown()).toBe("idle");
  act(() => root.unmount());
  root = createRoot(document.createElement("div"));
  type("", null);
  type("Hello team", null);
  expect(shown()).toBe("idle");
});
