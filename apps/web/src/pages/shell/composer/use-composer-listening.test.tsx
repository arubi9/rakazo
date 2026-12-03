// @vitest-environment jsdom
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { webLogoAvatarActivity } from "../../../lib/bots/logo-avatar-activity";
import { COMPOSER_LISTENING_MS, useComposerListening } from "./use-composer-listening";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let listen = () => {};
beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

function Probe({ botId, draft }: { botId?: string; draft: string }) {
  listen = useComposerListening(botId, draft);
  return null;
}
/** The draft changing without the person typing: opening a chat, a restore, a replacement. */
const show = (draft: string, botId: string | null = "bot-a") =>
  act(() => root.render(createElement(Probe, { botId: botId ?? undefined, draft })));
/** The person typing, as the textarea's change handler reports it. */
const type = (draft: string, botId: string | null = "bot-a") =>
  act(() => {
    listen();
    root.render(createElement(Probe, { botId: botId ?? undefined, draft }));
  });
const shown = () => webLogoAvatarActivity.getActivity("bot-a");

it("listens from the first keystroke until a pause after the last one", () => {
  show("");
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

it("stops on send and stays stopped when a failed send restores the draft", () => {
  show("");
  type("Hi");
  expect(shown()).toBe("listening");
  show("");
  expect(shown()).toBe("idle");
  show("Hi");
  expect(shown()).toBe("idle");
});

it("stops when the person clears the draft or the chat closes", () => {
  show("");
  type("Hi");
  type("");
  expect(shown()).toBe("idle");
  type("Hi again");
  expect(shown()).toBe("listening");
  act(() => root.unmount());
  root = createRoot(document.createElement("div"));
  expect(shown()).toBe("idle");
});

it("ignores a restored or replaced draft, and a group with no single listener", () => {
  show("A draft saved earlier");
  show("Words another composer wrote");
  expect(shown()).toBe("idle");
  act(() => root.unmount());
  root = createRoot(document.createElement("div"));
  show("", null);
  type("Hello team", null);
  expect(shown()).toBe("idle");
});
