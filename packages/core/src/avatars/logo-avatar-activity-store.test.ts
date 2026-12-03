import { afterEach, describe, expect, it, vi } from "vitest";
import type { LogoAvatarEvent } from "./logo-avatar-activity.js";
import {
  createLogoAvatarActivityStore,
  LOGO_AVATAR_SUCCESS_MS,
  LOGO_AVATAR_TOOL_RUN_LIMIT,
} from "./logo-avatar-activity-store.js";

const event = (
  seq: number,
  type: string,
  payload: Record<string, unknown> = {},
  runId = "run-a",
  threadId = "thread-a",
  botId = "bot-a",
): LogoAvatarEvent => ({ seq, type, payload, runId, threadId, botId });
const snapshot = (cursor: number) => ({
  threadId: "thread-a",
  cursor,
  botId: "bot-a",
  run: { id: "run-a", botId: "bot-a", status: "running" as const, trigger: "user" as const },
});

describe("live logo avatar activity store", () => {
  it("preserves a known tool when a second feed hydrates the same cursor", () => {
    const s = createLogoAvatarActivityStore();
    s.hydrate("chat", snapshot(0));
    s.apply("chat", event(1, "agent.tool.called", { name: "read_file", executionId: "read" }));
    s.hydrate("call", snapshot(1));
    expect(s.getActivity("bot-a")).toBe("reading");
    s.resetSource("chat");
    expect(s.getActivity("bot-a")).toBe("reading");
    s.apply("call", event(2, "agent.tool.completed", { executionId: "read" }));
    expect(s.getActivity("bot-a")).toBe("working");
    s.resetSource("call");
    s.hydrate("reconnect", snapshot(2));
    s.apply("reconnect", event(1, "agent.tool.called", { name: "read_file", executionId: "read" }));
    expect(s.getActivity("bot-a")).toBe("working");
  });
  it("tracks concurrent runs and restores another live tool after completion", () => {
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "agent.tool.called", { name: "read_file", executionId: "read" }));
    s.apply("chat", event(3, "run.started", { trigger: "user" }, "run-b"));
    s.apply(
      "chat",
      event(4, "agent.tool.called", { name: "computer_act", executionId: "screen" }, "run-b"),
    );
    expect(s.getActivity("bot-a")).toBe("computer");
    s.apply("chat", event(5, "run.completed", {}, "run-b"));
    expect(s.getActivity("bot-a")).toBe("reading");
    s.apply("chat", event(6, "agent.tool.completed", { executionId: "read" }));
    expect(s.getActivity("bot-a")).toBe("working");
    s.apply("chat", event(7, "run.cancelled"));
    expect(s.getActivity("bot-a")).toBe("idle");
  });
  it("deduplicates overlapping feeds and never resurrects a completed stale tool", () => {
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "agent.tool.called", { name: "read_file", executionId: "read" }));
    s.apply("call", event(2, "agent.tool.called", { name: "read_file", executionId: "read" }));
    s.apply("call", event(3, "agent.tool.completed", { executionId: "read" }));
    s.resetSource("call");
    expect(s.getActivity("bot-a")).toBe("working");
    s.apply("chat", event(2, "agent.tool.called", { name: "read_file", executionId: "read" }));
    expect(s.getActivity("bot-a")).toBe("working");
  });
  it("reconciles reconnect snapshots without replaying old tool activity", () => {
    const s = createLogoAvatarActivityStore();
    s.hydrate("chat", snapshot(10));
    s.apply("chat", event(9, "agent.tool.called", { name: "read_file", executionId: "old" }));
    expect(s.getActivity("bot-a")).toBe("working");
    s.apply("chat", event(11, "agent.tool.called", { name: "read_file", executionId: "new" }));
    expect(s.getActivity("bot-a")).toBe("reading");
    s.reconcile(snapshot(11));
    expect(s.getActivity("bot-a")).toBe("reading");
    s.reconcile(snapshot(12));
    expect(s.getActivity("bot-a")).toBe("working");
    s.resetSource("chat");
    expect(s.getActivity("bot-a", "running")).toBe("working");
  });
  it("scopes cursors per thread and cleanup per connection", () => {
    const s = createLogoAvatarActivityStore();
    s.apply("chat-a", event(100, "run.started", { trigger: "user" }));
    s.apply("chat-b", event(1, "run.started", { trigger: "user" }, "run-b", "thread-b", "bot-b"));
    s.apply(
      "chat-b",
      event(
        2,
        "agent.tool.called",
        { name: "web_fetch", executionId: "read" },
        "run-b",
        "thread-b",
        "bot-b",
      ),
    );
    s.resetSource("chat-a");
    expect(s.getActivity("bot-b")).toBe("reading");
    s.clear();
    expect(s.getActivity("bot-b", "idle")).toBe("idle");
  });
  it("uses genuine streamed text and clears composing at a durable reply", () => {
    const s = createLogoAvatarActivityStore();
    s.hydrate("chat", snapshot(0));
    s.apply(
      "chat",
      event(1, "thread.progress", { streaming: true, activity: true, text: "Reading" }),
    );
    expect(s.getActivity("bot-a")).toBe("working");
    s.apply("chat", event(2, "thread.progress", { streaming: true, delta: "Reply" }));
    expect(s.getActivity("bot-a")).toBe("talking");
    s.apply("chat", event(3, "thread.message.created", { role: "bot" }));
    expect(s.getActivity("bot-a")).toBe("working");
  });
  it("keeps background, unknown tools and missing provenance conservative", () => {
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "agent.tool.called", { name: "read_file", executionId: "read" }));
    expect(s.getActivity("bot-a", "running")).toBe("working");
    s.apply("chat", event(2, "run.started", { trigger: "tickets" }));
    s.apply("chat", event(3, "agent.tool.called", { name: "computer_act", executionId: "screen" }));
    expect(s.getActivity("bot-a", "running")).toBe("idle");
    s.apply("chat", event(4, "run.started", { trigger: "user" }, "visible"));
    s.apply(
      "chat",
      event(
        5,
        "agent.tool.called",
        { name: "some_provider_tool", executionId: "unknown" },
        "visible",
      ),
    );
    expect(s.getActivity("bot-a")).toBe("working");
  });
  it("publishes only semantic activity changes and handles wait/failure safely", () => {
    const s = createLogoAvatarActivityStore();
    let notifications = 0;
    s.subscribe(() => notifications++);
    s.hydrate("chat", snapshot(0));
    const first = notifications;
    s.apply("chat", event(1, "thread.progress", { streaming: true, delta: "a" }));
    s.apply("chat", event(2, "thread.progress", { streaming: true, delta: "ab" }));
    expect(notifications).toBe(first + 1);
    s.apply("chat", event(3, "run.waiting_input"));
    expect(s.getActivity("bot-a")).toBe("waiting");
    s.apply("chat", event(4, "run.failed"));
    expect(s.getActivity("bot-a")).toBe("error");
    s.apply("chat", event(5, "run.started", { trigger: "user" }, "new"));
    expect(s.getActivity("bot-a")).toBe("working");
  });
});

it("retains genuine thinking across duplicate owners, resets on fresh snapshots and prioritises concurrent real actions", () => {
  const s = createLogoAvatarActivityStore();
  s.hydrate("chat", snapshot(0));
  s.apply("chat", event(1, "thread.meta", { activity: { thinking: true } }));
  expect(s.getActivity("bot-a")).toBe("thinking");
  s.hydrate("call", snapshot(1)); // Preserve exact same-cursor detail, including thinking.
  s.apply("call", event(1, "thread.meta", { activity: { thinking: true } }));
  expect(s.getActivity("bot-a")).toBe("thinking");
  s.apply("call", event(2, "run.started", { trigger: "user" }, "run-b"));
  expect(s.getActivity("bot-a")).toBe("thinking"); // Genuine signal beats generic running.
  s.apply("call", event(3, "thread.progress", { streaming: true, delta: "Reply" }, "run-b"));
  expect(s.getActivity("bot-a")).toBe("talking");
  s.apply("call", event(4, "run.completed", {}, "run-b"));
  expect(s.getActivity("bot-a")).toBe("thinking");
  s.resetSource("chat");
  expect(s.getActivity("bot-a")).toBe("thinking");
  s.reconcile(snapshot(5));
  expect(s.getActivity("bot-a")).toBe("working");
  s.apply("call", event(4, "thread.meta", { activity: { thinking: true } }));
  expect(s.getActivity("bot-a")).toBe("working");
  s.apply("call", event(6, "thread.meta", { activity: { thinking: true } }));
  expect(s.getActivity("bot-a")).toBe("thinking");
  s.resetSource("call");
  s.hydrate("reconnect", snapshot(6));
  expect(s.getActivity("bot-a")).toBe("working");
  s.clear();
  expect(s.getActivity("bot-a")).toBe("idle");
});

it("lets an idle observed chat retain generic work reported elsewhere", () => {
  const s = createLogoAvatarActivityStore();
  s.hydrate("idle-dm", { threadId: "dm", botId: "bot-a", cursor: 0, run: null });
  expect(s.getActivity("bot-a", "running")).toBe("working");
  expect(s.getActivity("bot-a", "waiting_input")).toBe("waiting");
  expect(s.getActivity("bot-a", "failed")).toBe("error");
  expect(s.getActivity("bot-a", "idle")).toBe("idle");
  s.hydrate("group", snapshot(0));
  s.apply("group", event(1, "agent.tool.called", { name: "read_file", executionId: "read" }));
  expect(s.getActivity("bot-a", "running")).toBe("reading");
  vi.useFakeTimers();
  s.apply("group", event(2, "run.completed"));
  expect(s.getActivity("bot-a", "running")).toBe("success");
  vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS);
  vi.useRealTimers();
  expect(s.getActivity("bot-a", "running")).toBe("working");
  expect(s.getActivity("bot-a", "idle")).toBe("idle");
});

describe("a finished run", () => {
  afterEach(() => vi.useRealTimers());

  const read = { name: "read_file", executionId: "r" };
  const running = (cursor: number, status: "running" | "completed" = "running") => ({
    ...snapshot(cursor),
    run: { id: "run-a", botId: "bot-a", status, trigger: "user" as const },
  });
  const newer = (cursor: number, status: "queued" | "cancelled") => ({
    ...snapshot(cursor),
    run: { id: "run-b", botId: "bot-a", status, trigger: "user" as const },
  });
  it.each<[string, (s: ReturnType<typeof createLogoAvatarActivityStore>) => void]>([
    [
      "the feed reconnects while the run is still going",
      (s) => {
        s.resetSource("chat");
        s.hydrate("chat", running(3));
      },
    ],
    ["a routine snapshot arrives while it is still going", (s) => s.reconcile(running(3))],
    [
      "the run waits for a takeover and is queued again under the same id",
      (s) => {
        s.apply("chat", event(3, "computer.takeover.requested"));
        s.apply("chat", event(4, "computer.takeover.released"));
        s.apply("chat", event(5, "run.started", { trigger: "resume" }));
      },
    ],
  ])("still celebrates tool work when %s before it finishes", (_, between) => {
    vi.useFakeTimers();
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "agent.tool.called", read));
    s.apply("chat", event(2.5, "agent.tool.completed", { executionId: "r" }));
    between(s);
    s.apply("chat", event(10, "run.completed"));
    expect(s.getActivity("bot-a")).toBe("success");
  });

  it.each<[string, (s: ReturnType<typeof createLogoAvatarActivityStore>) => void]>([
    ["a settled snapshot overtakes its tool call", (s) => s.reconcile(running(4, "completed"))],
    ["a snapshot catches up to its tool call", (s) => s.reconcile(running(2))],
  ])("celebrates live tool work when %s", (_, overtake) => {
    vi.useFakeTimers();
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    overtake(s);
    s.apply("chat", event(2, "agent.tool.called", read));
    s.apply("chat", event(3, "run.completed"));
    expect(s.getActivity("bot-a")).toBe("success");
  });

  it.each<[string, (s: ReturnType<typeof createLogoAvatarActivityStore>) => void]>([
    [
      "the conversation being cleared",
      (s) => {
        s.reconcile({ ...snapshot(4), run: null });
        s.apply("chat", event(3, "run.completed"));
        s.apply("chat", event(4, "thread.cleared", {}, undefined));
      },
    ],
    [
      "a newer run that was queued and cancelled",
      (s) => {
        s.reconcile(newer(4, "queued"));
        s.reconcile(newer(5, "cancelled"));
        s.apply("chat", event(3, "run.completed"));
        s.apply("chat", event(4, "run.started", { trigger: "user" }, "run-b"));
        s.apply("chat", event(5, "run.cancelled", {}, "run-b"));
      },
    ],
  ])("never lets an overtaken completion outlive %s", (_, overtaken) => {
    vi.useFakeTimers();
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "agent.tool.called", read));
    overtaken(s);
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it.each<[string, (s: ReturnType<typeof createLogoAvatarActivityStore>) => void]>([
    ["a snapshot one event ahead", (s) => s.reconcile(running(4, "completed"))],
    [
      "its feed reconnecting",
      (s) => {
        s.resetSource("chat");
        s.hydrate("chat", running(4, "completed"));
      },
    ],
    [
      "background work starting",
      (s) => s.apply("chat", event(4, "run.started", { trigger: "tickets" }, "run-bg")),
    ],
  ])("keeps a live success to its deadline through %s", (_, after) => {
    vi.useFakeTimers();
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "agent.tool.called", read));
    s.apply("chat", event(3, "run.completed"));
    after(s);
    expect(s.getActivity("bot-a")).toBe("success");
    vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS);
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("ends a success at once for a newer foreground run or a clear", () => {
    vi.useFakeTimers();
    const s = createLogoAvatarActivityStore();
    const succeed = (seq: number, runId: string) => {
      s.apply("chat", event(seq, "run.started", { trigger: "user" }, runId));
      s.apply("chat", event(seq + 1, "agent.tool.called", read, runId));
      s.apply("chat", event(seq + 2, "run.completed", {}, runId));
      expect(s.getActivity("bot-a")).toBe("success");
    };
    succeed(1, "run-a");
    s.apply("chat", event(4, "run.started", { trigger: "user" }, "run-b"));
    s.apply("chat", event(5, "run.cancelled", {}, "run-b"));
    expect(s.getActivity("bot-a")).toBe("idle");
    succeed(6, "run-c");
    s.clear();
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("celebrates a live completion that arrives after a snapshot already passed it, once", () => {
    vi.useFakeTimers();
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "agent.tool.called", read));
    s.reconcile({ ...snapshot(4), run: null });
    expect(s.getActivity("bot-a")).toBe("idle");
    s.apply("chat", event(3, "run.completed"));
    expect(s.getActivity("bot-a")).toBe("success");
    vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS);
    s.apply("call", event(3, "run.completed"));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("drops an old success once a snapshot shows a newer run, even after that run ends", () => {
    vi.useFakeTimers();
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "agent.tool.called", read));
    s.apply("chat", event(3, "run.completed"));
    s.reconcile(newer(4, "queued"));
    expect(s.getActivity("bot-a")).toBe("working");
    s.reconcile(newer(5, "cancelled"));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("drops a success when its thread is cleared, and keeps another thread's", () => {
    vi.useFakeTimers();
    const s = createLogoAvatarActivityStore();
    const succeed = (source: string, threadId: string, botId: string) => {
      s.apply(
        source,
        event(1, "run.started", { trigger: "user" }, `run-${botId}`, threadId, botId),
      );
      s.apply(source, event(2, "agent.tool.called", read, `run-${botId}`, threadId, botId));
      s.apply(source, event(3, "run.completed", {}, `run-${botId}`, threadId, botId));
    };
    succeed("chat", "thread-a", "bot-a");
    succeed("group", "thread-b", "bot-b");
    s.apply("chat", event(4, "thread.cleared", {}, undefined));
    expect(s.getActivity("bot-a")).toBe("idle");
    expect(s.getActivity("bot-b")).toBe("success");
  });

  it("forgets a failed run's tools and keeps only the newest unfinished runs", () => {
    const s = createLogoAvatarActivityStore();
    const toolRun = (index: number) => {
      const runId = `run-${index}`;
      s.apply("chat", event(index * 2, "run.started", { trigger: "user" }, runId));
      s.apply("chat", event(index * 2 + 1, "agent.tool.called", read, runId));
    };
    toolRun(1);
    s.apply("chat", event(3.5, "run.failed", {}, "run-1"));
    s.apply("retry", event(1, "run.completed", {}, "run-1", "thread-retry"));
    expect(s.getActivity("bot-a")).toBe("error");
    for (let index = 2; index <= LOGO_AVATAR_TOOL_RUN_LIMIT + 2; index++) toolRun(index);
    s.resetSource("chat");
    // The oldest detached run fell out of the record; the newest is still known.
    s.apply("late", event(1, "run.completed", {}, "run-2", "thread-late"));
    expect(s.getActivity("bot-a")).toBe("idle");
    s.apply(
      "late",
      event(2, "run.completed", {}, `run-${LOGO_AVATAR_TOOL_RUN_LIMIT + 2}`, "thread-late"),
    );
    expect(s.getActivity("bot-a")).toBe("success");
  });

  it("never turns a snapshot of a finished tool-using run into a success", () => {
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "agent.tool.called", read));
    s.resetSource("chat");
    s.hydrate("chat", running(5, "completed"));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("shows success for a moment after live tool work, then rests and tells subscribers", () => {
    vi.useFakeTimers();
    const s = createLogoAvatarActivityStore();
    let notifications = 0;
    s.subscribe(() => notifications++);
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "agent.tool.called", { name: "write_file", executionId: "w" }));
    s.apply("chat", event(3, "agent.tool.completed", { executionId: "w" }));
    s.apply("chat", event(4, "run.completed"));
    expect(s.getActivity("bot-a")).toBe("success");
    const before = notifications;
    vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS - 1);
    expect(s.getActivity("bot-a")).toBe("success");
    vi.advanceTimersByTime(1);
    expect(s.getActivity("bot-a")).toBe("idle");
    expect(notifications).toBe(before + 1);
  });

  it("lets a new run replace the success at once", () => {
    vi.useFakeTimers();
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "agent.tool.called", { name: "read_file", executionId: "r" }));
    s.apply("chat", event(3, "run.completed"));
    s.apply("chat", event(4, "run.started", { trigger: "user" }, "run-b"));
    expect(s.getActivity("bot-a")).toBe("working");
    vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS);
    expect(s.getActivity("bot-a")).toBe("working");
  });

  it("rests straight away after a reply that used no tool", () => {
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "thread.progress", { streaming: true, delta: "Hi" }));
    s.apply("chat", event(3, "run.completed"));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("never celebrates a run that only arrives finished in a snapshot", () => {
    const s = createLogoAvatarActivityStore();
    s.hydrate("chat", {
      ...snapshot(5),
      run: { id: "run-a", botId: "bot-a", status: "completed", trigger: "user" },
    });
    expect(s.getActivity("bot-a")).toBe("idle");
    s.apply("chat", event(4, "run.completed"));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("keeps background work quiet when it finishes", () => {
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "tickets" }));
    s.apply("chat", event(2, "agent.tool.called", { name: "read_file", executionId: "r" }));
    s.apply("chat", event(3, "run.completed"));
    expect(s.getActivity("bot-a", "idle")).toBe("idle");
  });
});

it("publishes a background-only fallback change without exposing its activity", () => {
  const s = createLogoAvatarActivityStore();
  s.apply("chat", event(1, "run.started", { trigger: "tickets" }));
  expect(s.getActivity("bot-a", "running")).toBe("idle");
  let notifications = 0;
  s.subscribe(() => notifications++);
  s.hydrate("chat", { ...snapshot(2), run: null });
  expect(s.getActivity("bot-a", "running")).toBe("working");
  expect(notifications).toBe(1);
});
