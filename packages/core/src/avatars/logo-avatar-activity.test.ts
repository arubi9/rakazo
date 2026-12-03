import type { ProductEvent } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import type { LogoAvatarActivity } from "./logo-avatar-activity.js";
import {
  initialLogoAvatarSignals,
  listeningActivity,
  logoAvatarActivity,
  logoAvatarPose,
  reduceLogoAvatarSignals,
} from "./logo-avatar-activity.js";

function event(
  seq: number,
  type: ProductEvent["type"],
  payload: ProductEvent["payload"] = {},
  runId = "run-1",
): ProductEvent {
  return {
    id: `event-${seq}`,
    spaceId: "space-1",
    threadId: "thread-1",
    botId: "bot-1",
    runId,
    seq,
    type,
    payload,
    createdAt: "2026-10-27T12:00:00.000Z",
  };
}
const started = () =>
  reduceLogoAvatarSignals(
    initialLogoAvatarSignals("bot-1"),
    event(1, "run.started", { trigger: "user" }),
  );

type Step = [ProductEvent["type"], ProductEvent["payload"]?, string?];
const tool = (name: string): Step => ["agent.tool.called", { name, executionId: name }];
const played = (steps: Step[]) =>
  logoAvatarActivity(
    steps.reduce(
      (state, [type, payload, runId], index) =>
        reduceLogoAvatarSignals(state, event(index + 1, type, payload, runId)),
      initialLogoAvatarSignals("bot-1"),
    ),
  );
const start: Step = ["run.started", { trigger: "user" }];

describe("character state from an event sequence", () => {
  it.each<[string, Step[], LogoAvatarActivity]>([
    ["no run", [], "idle"],
    ["a run that just started", [start], "working"],
    [
      "a reported thinking marker",
      [start, ["thread.meta", { activity: { thinking: true } }]],
      "thinking",
    ],
    [
      "streamed reply text",
      [start, ["thread.progress", { delta: "Hi", streaming: true }]],
      "talking",
    ],
    ["a read tool", [start, tool("read_file")], "reading"],
    ["a file write", [start, tool("write_file")], "writing"],
    ["a computer tool", [start, tool("browser_act")], "computer"],
    ["any other tool", [start, tool("send_email")], "working"],
    ["a question for the person", [start, ["run.waiting_input"]], "waiting"],
    ["a takeover request", [start, ["computer.takeover.requested"]], "waiting"],
    ["a failed run", [start, ["run.failed"]], "error"],
    ["a cancelled run", [start, tool("read_file"), ["run.cancelled"]], "idle"],
    ["a finish after tool work", [start, tool("read_file"), ["run.completed"]], "success"],
    [
      "a plain reply finishing",
      [start, ["thread.progress", { delta: "Hi", streaming: true }], ["run.completed"]],
      "idle",
    ],
    ["background work", [["run.started", { trigger: "tickets" }], tool("read_file")], "idle"],
    [
      "background work finishing",
      [["run.started", { trigger: "tickets" }], tool("read_file"), ["run.completed"]],
      "idle",
    ],
  ])("%s shows %s", (_, steps, expected) => {
    expect(played(steps)).toBe(expected);
  });

  it("forgets a previous run's tool work when the next run starts", () => {
    const next: Step = ["run.started", { trigger: "user" }, "run-2"];
    expect(
      played([start, tool("read_file"), ["run.completed"], next, ["run.completed", {}, "run-2"]]),
    ).toBe("idle");
  });

  it("keeps the run's tool work when the same run starts again after waiting", () => {
    expect(
      played([
        start,
        tool("computer_act"),
        ["agent.tool.completed", { executionId: "computer_act" }],
        ["computer.takeover.requested"],
        ["computer.takeover.released"],
        ["run.started", { trigger: "resume" }],
        ["run.completed"],
      ]),
    ).toBe("success");
  });

  it.each<[LogoAvatarActivity, LogoAvatarActivity]>([
    ["idle", "listening"],
    ["success", "listening"],
    ["error", "listening"],
    ["working", "working"],
    ["talking", "talking"],
    ["thinking", "thinking"],
    ["waiting", "waiting"],
    ["computer", "computer"],
  ])("a person typing to a bot showing %s makes it show %s", (activity, expected) => {
    expect(listeningActivity(activity, true)).toBe(expected);
    expect(listeningActivity(activity, false)).toBe(activity);
  });

  it("draws the new states on the logo with the nearest pose it knows", () => {
    expect(logoAvatarPose("listening")).toBe("idle");
    expect(logoAvatarPose("success")).toBe("idle");
    expect(logoAvatarPose("talking")).toBe("writing");
    expect(logoAvatarPose("reading")).toBe("reading");
  });
});

describe("logo avatar activity from public events", () => {
  it("follows confirmed reading, reply talking, computer use and a successful finish", () => {
    let state = started();
    expect(logoAvatarActivity(state)).toBe("working");
    state = reduceLogoAvatarSignals(
      state,
      event(2, "agent.tool.called", { name: "read_file", executionId: "read-1" }),
    );
    expect(logoAvatarActivity(state)).toBe("reading");
    state = reduceLogoAvatarSignals(
      state,
      event(3, "agent.tool.completed", {
        name: "read_file",
        executionId: "read-1",
        outcome: "succeeded",
      }),
    );
    expect(logoAvatarActivity(state)).toBe("working");
    state = reduceLogoAvatarSignals(
      state,
      event(4, "thread.progress", { delta: "The summary is", streaming: true }),
    );
    expect(logoAvatarActivity(state)).toBe("talking");
    state = reduceLogoAvatarSignals(
      state,
      event(5, "agent.tool.called", { name: "computer_act", executionId: "computer-1" }),
    );
    expect(logoAvatarActivity(state)).toBe("computer");
    state = reduceLogoAvatarSignals(state, event(6, "run.completed"));
    expect(logoAvatarActivity(state)).toBe("success");
  });

  it.each(["read_file", "web_fetch", "read_history", "skill_read"])(
    "recognises the exact read operation %s",
    (name) => {
      expect(
        logoAvatarActivity(
          reduceLogoAvatarSignals(
            started(),
            event(2, "agent.tool.called", { name, executionId: "tool-1" }),
          ),
        ),
      ).toBe("reading");
    },
  );

  it("recognises a file write without calling it streamed reply text", () => {
    const state = reduceLogoAvatarSignals(
      started(),
      event(2, "agent.tool.called", { name: "write_file", executionId: "write-1" }),
    );
    expect(logoAvatarActivity(state)).toBe("writing");
    expect(state.composing).toBe(false);
  });

  it("does not invent thinking, reading or computer use from narration or a running computer", () => {
    let state = reduceLogoAvatarSignals(
      started(),
      event(2, "thread.progress", {
        text: "Thinking about reading on the computer",
        activity: true,
      }),
    );
    expect(logoAvatarActivity(state)).toBe("working");
    state = reduceLogoAvatarSignals(state, event(3, "computer.status", { state: "running" }));
    expect(logoAvatarActivity(state)).toBe("working");
    state = reduceLogoAvatarSignals(
      state,
      event(4, "agent.tool.called", { name: "connector_read_something", executionId: "unknown" }),
    );
    expect(logoAvatarActivity(state)).toBe("working");
  });

  it("tracks concurrent tool executions and does not clear the newer one on an old completion", () => {
    let state = reduceLogoAvatarSignals(
      started(),
      event(2, "agent.tool.called", { name: "read_file", executionId: "read" }),
    );
    state = reduceLogoAvatarSignals(
      state,
      event(3, "agent.tool.called", { name: "browser_snapshot", executionId: "screen" }),
    );
    state = reduceLogoAvatarSignals(
      state,
      event(4, "agent.tool.completed", { executionId: "read", outcome: "succeeded" }),
    );
    expect(logoAvatarActivity(state)).toBe("computer");
    state = reduceLogoAvatarSignals(
      state,
      event(5, "agent.tool.completed", { executionId: "screen", outcome: "error" }),
    );
    expect(logoAvatarActivity(state)).toBe("working");
  });

  it.each([
    "run.waiting_input",
    "computer.takeover.requested",
    "computer.takeover.granted",
  ] as const)("stops active work on %s", (type) => {
    const reading = reduceLogoAvatarSignals(
      started(),
      event(2, "agent.tool.called", { name: "read_file", executionId: "read" }),
    );
    const waiting = reduceLogoAvatarSignals(reading, event(3, type));
    expect(logoAvatarActivity(waiting)).toBe("waiting");
    expect(waiting.tools).toEqual([]);
    expect(
      logoAvatarActivity(reduceLogoAvatarSignals(waiting, event(4, "computer.takeover.released"))),
    ).toBe("working");
  });

  it("clears a cancelled run immediately and only shows error on a failed run", () => {
    const writing = reduceLogoAvatarSignals(
      started(),
      event(2, "thread.progress", { delta: "Reply", streaming: true }),
    );
    expect(logoAvatarActivity(reduceLogoAvatarSignals(writing, event(3, "run.cancelled")))).toBe(
      "idle",
    );
    expect(logoAvatarActivity(reduceLogoAvatarSignals(writing, event(3, "run.failed")))).toBe(
      "error",
    );
  });

  it("ignores stale events, another bot and completion from a prior run", () => {
    const state = started();
    expect(reduceLogoAvatarSignals(state, event(0, "run.failed"))).toBe(state);
    expect(
      reduceLogoAvatarSignals(state, { ...event(2, "run.failed"), botId: "another-bot" }),
    ).toBe(state);
    expect(
      logoAvatarActivity(reduceLogoAvatarSignals(state, event(3, "run.failed", {}, "older-run"))),
    ).toBe("working");
  });

  it("keeps hidden background ticket work out of avatar activity", () => {
    let state = reduceLogoAvatarSignals(
      initialLogoAvatarSignals("bot-1"),
      event(1, "run.started", { trigger: "tickets" }),
    );
    state = reduceLogoAvatarSignals(
      state,
      event(2, "agent.tool.called", { name: "read_file", executionId: "hidden-read" }),
    );
    expect(logoAvatarActivity(state)).toBe("idle");
  });
});

describe("genuine coarse thinking activity", () => {
  it("requires an explicit scoped lifecycle marker and yields to streamed output/tools", () => {
    let state = reduceLogoAvatarSignals(
      started(),
      event(2, "thread.meta", { activity: { thinking: true } }),
    );
    expect(logoAvatarActivity(state)).toBe("thinking");
    state = reduceLogoAvatarSignals(
      state,
      event(3, "thread.meta", { activity: { thinking: false } }),
    );
    expect(logoAvatarActivity(state)).toBe("working");
    state = reduceLogoAvatarSignals(
      state,
      event(4, "thread.meta", { activity: { thinking: true } }),
    );
    state = reduceLogoAvatarSignals(
      state,
      event(5, "thread.progress", { streaming: true, delta: "Reply" }),
    );
    expect(logoAvatarActivity(state)).toBe("talking");
    expect(state.thinking).toBe(false);
    state = reduceLogoAvatarSignals(
      state,
      event(6, "agent.tool.called", { name: "read_file", executionId: "read" }),
    );
    state = reduceLogoAvatarSignals(
      state,
      event(7, "thread.meta", { activity: { thinking: true } }),
    );
    expect(logoAvatarActivity(state)).toBe("reading");
    expect(state.thinking).toBe(false);
    state = reduceLogoAvatarSignals(
      state,
      event(8, "agent.tool.completed", { executionId: "read" }),
    );
    expect(logoAvatarActivity(state)).toBe("working");
    state = reduceLogoAvatarSignals(
      state,
      event(9, "thread.meta", { activity: { thinking: true } }, "other-run"),
    );
    expect(logoAvatarActivity(state)).toBe("working");
  });
  it.each([
    "run.completed",
    "run.cancelled",
    "run.failed",
    "run.waiting_input",
    "computer.takeover.requested",
    "computer.takeover.granted",
    "computer.takeover.released",
  ] as const)("clears thinking at %s and cannot revive a terminal/waiting run", (boundary) => {
    let state = reduceLogoAvatarSignals(
      started(),
      event(2, "thread.meta", { activity: { thinking: true } }),
    );
    state = reduceLogoAvatarSignals(state, event(3, boundary));
    expect(state.thinking).toBe(false);
    if (boundary !== "computer.takeover.released") {
      state = reduceLogoAvatarSignals(
        state,
        event(4, "thread.meta", { activity: { thinking: true } }),
      );
      expect(state.thinking).toBe(false);
    }
  });
  it("does not guess from malformed markers, background work or snapshot status", () => {
    const state = started();
    for (const payload of [{}, { activity: { thinking: "true" } }, { text: "Thinking" }]) {
      expect(
        logoAvatarActivity(reduceLogoAvatarSignals(state, event(2, "thread.meta", payload))),
      ).toBe("working");
    }
    const background = reduceLogoAvatarSignals(
      initialLogoAvatarSignals("bot-1"),
      event(1, "run.started", { trigger: "tickets" }),
    );
    expect(
      logoAvatarActivity(
        reduceLogoAvatarSignals(
          background,
          event(2, "thread.meta", { activity: { thinking: true } }),
        ),
      ),
    ).toBe("idle");
  });
});
