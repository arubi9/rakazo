import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogoAvatarEvent } from "./logo-avatar-activity.js";
import type { LogoAvatarActivitySnapshot } from "./logo-avatar-activity-store.js";
import {
  createLogoAvatarActivityStore,
  LOGO_AVATAR_SUCCESS_MS,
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
  s.apply("group", event(2, "run.completed", { usedTools: true }));
  expect(s.getActivity("bot-a", "running")).toBe("success");
  vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS);
  vi.useRealTimers();
  expect(s.getActivity("bot-a", "running")).toBe("working");
  expect(s.getActivity("bot-a", "idle")).toBe("idle");
});

describe("a finished run", () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(() => vi.useFakeTimers());

  type Store = ReturnType<typeof createLogoAvatarActivityStore>;
  type Status = "queued" | "running" | "completed" | "cancelled";
  const read = { name: "read_file", executionId: "r" };
  const tools = { usedTools: true };
  const run = (status: Status, id = "run-a", usedTools?: boolean) => ({
    id,
    botId: "bot-a",
    status,
    trigger: "user" as const,
    ...(usedTools === undefined ? {} : { usedTools }),
  });
  /** What threads.get returns: the run going, if any, and runs that completed moments ago. */
  const snap = (
    cursor: number,
    going: ReturnType<typeof run> | null,
    completedRuns: ReturnType<typeof run>[] = [],
  ): LogoAvatarActivitySnapshot => ({
    threadId: "thread-a",
    cursor,
    botId: "bot-a",
    run: going,
    activeRuns: going ? [going] : [],
    completedRuns,
  });
  const done = (usedTools = true, id = "run-a") => run("completed", id, usedTools);
  const startLive = (s: Store, source = "chat") => {
    s.apply(source, event(1, "run.started", { trigger: "user" }));
    s.apply(source, event(2, "agent.tool.called", read));
  };

  it.each<[string, (s: Store) => void]>([
    ["a live completion", (s) => s.apply("chat", event(2, "run.completed", tools))],
    ["a later snapshot", (s) => s.reconcile(snap(2, null, [done()]))],
  ])("celebrates a run already going when a chat opens, learning its end from %s", (_, end) => {
    const s = createLogoAvatarActivityStore();
    s.hydrate("chat", snap(1, run("running")));
    expect(s.getActivity("bot-a")).toBe("working");
    end(s);
    expect(s.getActivity("bot-a")).toBe("success");
  });

  it("celebrates a run first seen in a snapshot when a settled snapshot overtakes its events", () => {
    const s = createLogoAvatarActivityStore();
    s.hydrate("chat", snap(1, run("running")));
    expect(s.getActivity("bot-a")).toBe("working");
    s.reconcile(snap(3, null, [done()]));
    expect(s.getActivity("bot-a")).toBe("success");
    s.apply("chat", event(2, "agent.tool.called", read));
    expect(s.getActivity("bot-a")).toBe("success");
    s.apply("chat", event(3, "run.completed", tools));
    expect(s.getActivity("bot-a")).toBe("success");
    vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS);
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("celebrates a run seen going when a reconnect's snapshot shows it completed with tools", () => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    expect(s.getActivity("bot-a")).toBe("reading");
    s.resetSource("chat");
    s.hydrate("chat", snap(3, null, [done()]));
    expect(s.getActivity("bot-a")).toBe("success");
    s.apply("chat", event(3, "run.completed", tools));
    expect(s.getActivity("bot-a")).toBe("success");
  });

  it.each<[string, (s: Store) => void]>([
    ["a page load", () => undefined],
    ["a reconnect after a reply without tools", (s) => startLive(s)],
  ])("never celebrates a completion that %s only sees settled", (_, before) => {
    const s = createLogoAvatarActivityStore();
    before(s);
    s.resetSource("chat");
    s.hydrate("chat", snap(3, null, [done(false)]));
    expect(s.getActivity("bot-a")).toBe("idle");
    s.hydrate("other", { ...snap(5, null, [done()]), threadId: "thread-b" });
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("learns the outcome from a call feed that opens past events an open chat still owes", () => {
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.hydrate("call", snap(3, null, [done()]));
    expect(s.getActivity("bot-a")).toBe("success");
    s.apply("chat", event(2, "agent.tool.called", read));
    s.apply("chat", event(3, "run.completed", tools));
    expect(s.getActivity("bot-a")).toBe("success");
    vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS);
    s.apply("call", event(3, "run.completed", tools));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it.each<[string, (s: Store) => void]>([
    [
      "the feed reconnects while the run is still going",
      (s) => {
        s.resetSource("chat");
        s.hydrate("chat", snap(3, run("running")));
      },
    ],
    [
      "a routine snapshot arrives while it is still going",
      (s) => s.reconcile(snap(3, run("running"))),
    ],
    [
      "the run waits for a takeover and is queued again under the same id",
      (s) => {
        s.apply("chat", event(3, "computer.takeover.requested"));
        s.apply("chat", event(4, "computer.takeover.released"));
        s.apply("chat", event(5, "run.started", { trigger: "resume" }));
      },
    ],
  ])("still celebrates tool work when %s before it finishes", (_, between) => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    between(s);
    s.apply("chat", event(10, "run.completed", tools));
    expect(s.getActivity("bot-a")).toBe("success");
  });

  it.each<[string, boolean]>([
    ["omits the earlier run", false],
    ["shows the earlier run completed", true],
  ])(
    "never celebrates a delayed completion after a newer run was queued and cancelled, when the snapshot %s",
    (_, reportsCompletion) => {
      const s = createLogoAvatarActivityStore();
      const completed = reportsCompletion ? [done()] : [];
      startLive(s);
      expect(s.getActivity("bot-a")).toBe("reading");
      s.reconcile(snap(4, run("queued", "run-b"), completed));
      expect(s.getActivity("bot-a")).toBe("working");
      s.reconcile(snap(5, null, completed));
      expect(s.getActivity("bot-a")).toBe("idle");
      s.apply("chat", event(3, "run.completed", tools));
      expect(s.getActivity("bot-a")).toBe("idle");
      s.apply("chat", event(4, "run.started", { trigger: "user" }, "run-b"));
      expect(s.getActivity("bot-a")).toBe("idle");
      s.apply("chat", event(5, "run.cancelled", {}, "run-b"));
      expect(s.getActivity("bot-a")).toBe("idle");
      vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS);
      expect(s.getActivity("bot-a")).toBe("idle");
    },
  );

  it("never celebrates a newer run cancelled before it started", () => {
    const s = createLogoAvatarActivityStore();
    s.reconcile(snap(0, null));
    s.hydrate("chat", snap(1, run("queued", "run-b")));
    expect(s.getActivity("bot-a")).toBe("working");
    s.apply("chat", event(2, "run.cancelled", {}, "run-b"));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it.each<[string, (s: Store) => void]>([
    [
      "arrives live",
      (s) => {
        s.reconcile(snap(4, null));
        s.apply("chat", event(5, "thread.cleared", {}, undefined));
      },
    ],
    [
      "arrives after a replacement feed's snapshot",
      (s) => {
        s.resetSource("chat");
        s.hydrate("chat", snap(5, null, [done(false)]));
        s.apply("chat", event(4, "thread.cleared", {}, undefined));
      },
    ],
  ])("drops a success when the clear of its thread %s", (_, clear) => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.apply("chat", event(3, "run.completed", tools));
    expect(s.getActivity("bot-a")).toBe("success");
    clear(s);
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it.each<[string, (s: Store) => void]>([
    ["a snapshot one event ahead", (s) => s.reconcile(snap(4, null, [done()]))],
    [
      "its feed reconnecting",
      (s) => {
        s.resetSource("chat");
        s.hydrate("chat", snap(4, null, [done()]));
      },
    ],
    [
      "a reconnect whose snapshot predates the completion",
      (s) => {
        s.resetSource("chat");
        s.hydrate("chat", snap(4, null));
      },
    ],
    [
      "background work starting",
      (s) => s.apply("chat", event(4, "run.started", { trigger: "tickets" }, "run-bg")),
    ],
  ])("keeps a live success to its deadline through %s", (_, after) => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.apply("chat", event(3, "run.completed", tools));
    after(s);
    expect(s.getActivity("bot-a")).toBe("success");
    vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS);
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it.each<[string, (s: Store) => void]>([
    [
      "after a snapshot that leaves the run out",
      (s) => {
        s.hydrate("chat", snap(15, null));
        expect(s.getActivity("bot-a")).toBe("idle");
        s.apply("chat", event(14, "run.completed", tools));
      },
    ],
    [
      "before a snapshot that leaves the run out",
      (s) => {
        s.hydrate("chat", snap(2, run("running")));
        s.apply("chat", event(14, "run.completed", tools));
        expect(s.getActivity("bot-a")).toBe("success");
        s.reconcile(snap(15, null));
      },
    ],
  ])("celebrates a watched run's completion that arrives %s", (_, deliver) => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    expect(s.getActivity("bot-a")).toBe("reading");
    s.resetSource("chat");
    deliver(s);
    expect(s.getActivity("bot-a")).toBe("success");
  });

  it.each<[string, (s: Store) => void]>([
    [
      "after a snapshot that leaves the run out",
      (s) => {
        s.hydrate("chat", snap(6, null));
        expect(s.getActivity("bot-a")).toBe("success");
        s.apply("chat", event(6, "thread.cleared", {}, undefined));
      },
    ],
    [
      "before a snapshot that leaves the run out",
      (s) => {
        s.hydrate("chat", snap(3, null));
        s.apply("chat", event(6, "thread.cleared", {}, undefined));
        expect(s.getActivity("bot-a")).toBe("idle");
        s.reconcile(snap(6, null));
      },
    ],
  ])("ends a success when the clear of its thread arrives %s", (_, deliver) => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.apply("chat", event(3, "run.completed", tools));
    s.resetSource("chat");
    deliver(s);
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("waits for a snapshot when an older worker completes a run without saying whether it used tools", () => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.apply("chat", event(3, "run.completed"));
    expect(s.getActivity("bot-a")).toBe("idle");
    s.reconcile(snap(4, null, [done()]));
    expect(s.getActivity("bot-a")).toBe("success");
  });

  it("rests for good when the server says the run used no tool, whatever a snapshot says later", () => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.apply("chat", event(3, "run.completed", { usedTools: false }));
    expect(s.getActivity("bot-a")).toBe("idle");
    s.reconcile(snap(4, null, [done()]));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("ends a success when a newer run it never saw going is cancelled", () => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.apply("chat", event(3, "run.completed", tools));
    expect(s.getActivity("bot-a")).toBe("success");
    s.apply("chat", event(4, "thread.message.created", { role: "user" }, "run-b"));
    expect(s.getActivity("bot-a")).toBe("success");
    // The send's snapshot shares the message's cursor, so it is dropped with run B queued.
    s.reconcile(snap(4, run("queued", "run-b"), [done()]));
    expect(s.getActivity("bot-a")).toBe("success");
    s.apply("chat", event(5, "run.cancelled", {}, "run-b"));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("ends a success a replacement snapshot gave once the newer run's owed cancel arrives", () => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.resetSource("chat");
    s.hydrate("chat", snap(5, null, [done()]));
    expect(s.getActivity("bot-a")).toBe("success");
    s.apply("chat", event(3, "run.completed", tools));
    expect(s.getActivity("bot-a")).toBe("success");
    s.apply("chat", event(4, "thread.message.created", { role: "user" }, "run-b"));
    expect(s.getActivity("bot-a")).toBe("success");
    s.apply("chat", event(5, "run.cancelled", {}, "run-b"));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it.each<[number, string]>([
    [30_000, "success"],
    [91_000, "idle"],
  ])("forgets a run left in a closed chat after a while (%i ms gives %s)", (away, shown) => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.resetSource("chat");
    vi.advanceTimersByTime(away);
    s.resetSource("other-chat");
    s.hydrate("chat", snap(5, null, [done()]));
    expect(s.getActivity("bot-a")).toBe(shown);
  });

  it("ends a success at once for a newer foreground run or a clear", () => {
    const s = createLogoAvatarActivityStore();
    const succeed = (seq: number, runId: string) => {
      s.apply("chat", event(seq, "run.started", { trigger: "user" }, runId));
      s.apply("chat", event(seq + 1, "agent.tool.called", read, runId));
      s.apply("chat", event(seq + 2, "run.completed", tools, runId));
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

  it("drops an old success once a snapshot shows a newer run, even after that run ends", () => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.apply("chat", event(3, "run.completed", tools));
    s.reconcile(snap(4, run("queued", "run-b"), [done()]));
    expect(s.getActivity("bot-a")).toBe("working");
    s.reconcile(snap(5, null, [done()]));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("drops a success when its thread is cleared, and keeps another thread's", () => {
    const s = createLogoAvatarActivityStore();
    const succeed = (source: string, threadId: string, botId: string) => {
      s.apply(
        source,
        event(1, "run.started", { trigger: "user" }, `run-${botId}`, threadId, botId),
      );
      s.apply(source, event(2, "agent.tool.called", read, `run-${botId}`, threadId, botId));
      s.apply(source, event(3, "run.completed", tools, `run-${botId}`, threadId, botId));
    };
    succeed("chat", "thread-a", "bot-a");
    succeed("group", "thread-b", "bot-b");
    s.apply("chat", event(4, "thread.cleared", {}, undefined));
    expect(s.getActivity("bot-a")).toBe("idle");
    expect(s.getActivity("bot-b")).toBe("success");
  });

  it("shows success for a moment after tool work, then rests and tells subscribers", () => {
    const s = createLogoAvatarActivityStore();
    let notifications = 0;
    s.subscribe(() => notifications++);
    s.apply("chat", event(1, "run.started", { trigger: "user" }));
    s.apply("chat", event(2, "run.completed", tools));
    expect(s.getActivity("bot-a")).toBe("success");
    const before = notifications;
    vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS - 1);
    expect(s.getActivity("bot-a")).toBe("success");
    vi.advanceTimersByTime(1);
    expect(s.getActivity("bot-a")).toBe("idle");
    expect(notifications).toBe(before + 1);
  });

  it("lets a new run replace the success at once", () => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.apply("chat", event(3, "run.completed", tools));
    s.apply("chat", event(4, "run.started", { trigger: "user" }, "run-b"));
    expect(s.getActivity("bot-a")).toBe("working");
    vi.advanceTimersByTime(LOGO_AVATAR_SUCCESS_MS);
    expect(s.getActivity("bot-a")).toBe("working");
  });

  it("rests straight away after a run the server says used no tool", () => {
    const s = createLogoAvatarActivityStore();
    startLive(s);
    s.apply("chat", event(3, "run.completed", { usedTools: false }));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("never celebrates a completion it did not see start", () => {
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.completed", tools));
    expect(s.getActivity("bot-a")).toBe("idle");
  });

  it("keeps background work quiet when it finishes", () => {
    const s = createLogoAvatarActivityStore();
    s.apply("chat", event(1, "run.started", { trigger: "tickets" }));
    s.apply("chat", event(2, "run.completed", tools));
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
