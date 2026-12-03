import type { Run } from "@rakazo/contracts";
import { isBackgroundRunTrigger, isRunWaitingOnUser, isRunWorking } from "../runs/run-state.js";
import type {
  LogoAvatarActivity,
  LogoAvatarEvent,
  LogoAvatarSignals,
} from "./logo-avatar-activity.js";
import {
  initialLogoAvatarSignals,
  logoAvatarActivity,
  reduceLogoAvatarSignals,
} from "./logo-avatar-activity.js";

type ActivityRun = Pick<Run, "id" | "botId" | "status" | "trigger">;
export interface LogoAvatarActivitySnapshot {
  threadId: string;
  cursor: number;
  botId?: string;
  run?: ActivityRun | null;
  activeRuns?: readonly ActivityRun[];
}

/** The status fallback deliberately never invents reading, typing or thinking. */
export function logoAvatarStatusActivity(status?: string): LogoAvatarActivity {
  if (status === "failed") return "error";
  if (status && isRunWaitingOnUser(status)) return "waiting";
  return status && isRunWorking(status) ? "working" : "idle";
}

/** Concurrent runs show the most specific work, lowest first. */
const PRIORITY: readonly LogoAvatarActivity[] = [
  "idle",
  "listening",
  "error",
  "success",
  "waiting",
  "working",
  "thinking",
  "talking",
  "reading",
  "writing",
  "computer",
];

/** How long a live, tool-using completion shows as success before the bot rests. */
export const LOGO_AVATAR_SUCCESS_MS = 2000;

/** Unfinished runs whose live start or tool calls are remembered while a feed may be detached. */
export const LOGO_AVATAR_TOOL_RUN_LIMIT = 256;

type Thread = {
  /** The newest event seq a snapshot or event shows; display ignores anything older. */
  cursor: number;
  /** The newest event seq a feed started at or delivered; refreshed snapshots never move it. */
  seen: number;
  owners: Set<string>;
  runs: Map<string, { signals: LogoAvatarSignals; stamp: number }>;
  idleBots: Set<string>;
};
type LiveRun = { botId: string; threadId: string; background: boolean; tools: boolean };

/**
 * Per-app live activity projection. Sources own thread lifetimes, while one cursor
 * per thread deduplicates overlapping chat/call feeds. Snapshots and reconnects
 * discard live provider/tool/composing detail: old events never become current activity.
 * Success follows live events in their own order instead: a foreground run's first live
 * completion after a live tool call shows success until its deadline, the bot's next
 * foreground run or another run's outcome, its conversation being cleared, or `clear()`.
 * A refreshed snapshot that overtook the stream changes none of that, and a feed
 * reconnecting keeps it; only events older than where a feed started count as replay.
 */
export function createLogoAvatarActivityStore() {
  const threads = new Map<string, Thread>();
  const sources = new Map<string, Set<string>>();
  const listeners = new Set<() => void>();
  let activities = new Map<string, LogoAvatarActivity>();
  let backgroundOnly = new Set<string>();
  let stamp = 0;
  const liveRuns = new Map<string, LiveRun>();
  const successes = new Map<
    string,
    { runId: string; threadId: string; timer: ReturnType<typeof setTimeout> }
  >();
  const endSuccess = (botId: string) => {
    const success = successes.get(botId);
    if (!success) return false;
    clearTimeout(success.timer);
    successes.delete(botId);
    return true;
  };
  /** A newer foreground run, or another run's outcome, replaces the bot's success. */
  const supersede = (botId: string, runId: string) =>
    successes.get(botId)?.runId !== runId && endSuccess(botId);
  const remember = (runId: string, run: LiveRun) => {
    liveRuns.delete(runId);
    liveRuns.set(runId, run);
    // ponytail: keeps the 256 most recent unfinished runs; one whose feed stays detached
    // past that finishes without a success. Raise it if clients watch more at once.
    if (liveRuns.size > LOGO_AVATAR_TOOL_RUN_LIMIT) liveRuns.delete(liveRuns.keys().next().value!);
  };
  const busyElsewhere = (botId: string, runId: string) =>
    [...threads.values()].some((thread) =>
      [...thread.runs].some(
        ([id, { signals }]) =>
          id !== runId &&
          signals.botId === botId &&
          !signals.background &&
          (isRunWorking(signals.status) || isRunWaitingOnUser(signals.status)),
      ),
    );
  const celebrate = (runId: string, { botId, threadId }: LiveRun) => {
    endSuccess(botId);
    const timer = setTimeout(() => {
      if (successes.get(botId)?.runId !== runId) return;
      successes.delete(botId);
      publish();
    }, LOGO_AVATAR_SUCCESS_MS);
    successes.set(botId, { runId, threadId, timer });
    return true;
  };
  /** Records one live event's evidence and reports whether a success began or ended. */
  const observe = (thread: Thread, event: LogoAvatarEvent): boolean => {
    if (event.type === "thread.cleared") {
      let ended = false;
      for (const [botId, success] of successes)
        if (success.threadId === event.threadId) ended = endSuccess(botId) || ended;
      for (const [runId, run] of liveRuns)
        if (run.threadId === event.threadId) liveRuns.delete(runId);
      return ended;
    }
    const { botId, runId } = event;
    if (!botId || !runId) return false;
    const shown = thread.runs.get(runId)?.signals;
    // A run first seen in a snapshot keeps that snapshot's provenance; an unknown one stays quiet.
    const known =
      liveRuns.get(runId) ??
      (shown && { botId, threadId: event.threadId, background: shown.background, tools: false });
    if (event.type === "run.started") {
      // Another attempt of the same run (a resume or requeue) keeps its provenance and tools.
      const background =
        known?.background ?? isBackgroundRunTrigger(String(event.payload.trigger ?? ""));
      remember(runId, { botId, threadId: event.threadId, background, tools: !!known?.tools });
      return !background && supersede(botId, runId);
    }
    if (!known || known.background) return false;
    if (event.type === "agent.tool.called") remember(runId, { ...known, tools: true });
    if (
      event.type !== "run.completed" &&
      event.type !== "run.cancelled" &&
      event.type !== "run.failed"
    )
      return false;
    liveRuns.delete(runId);
    return event.type === "run.completed" && known.tools && !busyElsewhere(botId, runId)
      ? celebrate(runId, known)
      : supersede(botId, runId);
  };

  const publish = () => {
    const grouped = new Map<string, { signals: LogoAvatarSignals; stamp: number }[]>();
    const next = new Map<string, LogoAvatarActivity>();
    const nextBackgroundOnly = new Set<string>();
    for (const thread of threads.values()) {
      for (const botId of thread.idleBots) next.set(botId, "idle");
      for (const run of thread.runs.values()) {
        const list = grouped.get(run.signals.botId) ?? [];
        list.push(run);
        grouped.set(run.signals.botId, list);
      }
    }
    for (const [botId, all] of grouped) {
      const foreground = all.filter(({ signals }) => !signals.background);
      if (!foreground.length) nextBackgroundOnly.add(botId);
      const active = foreground.filter(
        ({ signals }) => isRunWorking(signals.status) || isRunWaitingOnUser(signals.status),
      );
      if (active.length) {
        let selected: LogoAvatarActivity = "idle";
        for (const run of active) {
          const activity = logoAvatarActivity(run.signals);
          if (PRIORITY.indexOf(activity) > PRIORITY.indexOf(selected)) selected = activity;
        }
        next.set(botId, selected);
      } else {
        const latest = foreground.reduce<(typeof foreground)[number] | undefined>(
          (previous, run) => (!previous || run.stamp > previous.stamp ? run : previous),
          undefined,
        );
        next.set(
          botId,
          successes.has(botId) ? "success" : latest?.signals.status === "failed" ? "error" : "idle",
        );
      }
    }
    for (const botId of successes.keys()) if (!grouped.has(botId)) next.set(botId, "success");
    if (
      next.size === activities.size &&
      [...next].every(([botId, value]) => activities.get(botId) === value) &&
      nextBackgroundOnly.size === backgroundOnly.size &&
      [...nextBackgroundOnly].every((botId) => backgroundOnly.has(botId))
    )
      return;
    activities = next;
    backgroundOnly = nextBackgroundOnly;
    for (const listener of listeners) listener();
  };
  const own = (source: string, threadId: string) => {
    let thread = threads.get(threadId);
    if (!thread) {
      thread = { cursor: -1, seen: -1, owners: new Set(), runs: new Map(), idleBots: new Set() };
      threads.set(threadId, thread);
    }
    thread.owners.add(source);
    const owned = sources.get(source) ?? new Set<string>();
    owned.add(threadId);
    sources.set(source, owned);
    return thread;
  };
  const projectSnapshot = (thread: Thread, snapshot: LogoAvatarActivitySnapshot) => {
    thread.cursor = snapshot.cursor;
    thread.runs.clear();
    thread.idleBots.clear();
    if (snapshot.botId) thread.idleBots.add(snapshot.botId);
    for (const run of [snapshot.run, ...(snapshot.activeRuns ?? [])]) {
      if (!run) continue;
      // A newer foreground run of the bot, here or running anywhere, ends its old success.
      const success = successes.get(run.botId);
      if (
        success &&
        success.runId !== run.id &&
        !isBackgroundRunTrigger(run.trigger) &&
        (success.threadId === snapshot.threadId ||
          isRunWorking(run.status) ||
          isRunWaitingOnUser(run.status))
      )
        endSuccess(run.botId);
      thread.runs.set(run.id, {
        signals: {
          ...initialLogoAvatarSignals(run.botId),
          runId: run.id,
          status: run.status,
          cursor: snapshot.cursor,
          background: isBackgroundRunTrigger(run.trigger),
        },
        stamp: ++stamp,
      });
    }
    publish();
  };
  /** Moves the shown activity to a live event and reports whether it changed. */
  const projectEvent = (thread: Thread, event: LogoAvatarEvent): boolean => {
    if (event.seq <= thread.cursor) return false;
    thread.cursor = event.seq;
    if (event.type === "thread.cleared") {
      for (const run of thread.runs.values()) thread.idleBots.add(run.signals.botId);
      if (event.botId) thread.idleBots.add(event.botId);
      thread.runs.clear();
      return true;
    }
    if (!event.botId || !event.runId) return false;
    const previous = thread.runs.get(event.runId);
    // A missed run start/absent snapshot has unknown provenance, including whether
    // it is background work. Keep the status fallback generic until reconciled.
    if (!previous && event.type !== "run.started") return false;
    const signals = reduceLogoAvatarSignals(
      previous?.signals ?? initialLogoAvatarSignals(event.botId),
      event,
    );
    if (previous?.signals === signals) return false;
    thread.idleBots.delete(event.botId);
    thread.runs.set(event.runId, { signals, stamp: ++stamp });
    if (!isRunWorking(signals.status) && !isRunWaitingOnUser(signals.status)) {
      for (const [otherId, old] of thread.runs) {
        if (
          otherId !== event.runId &&
          old.signals.botId === event.botId &&
          old.signals.background === signals.background &&
          !isRunWorking(old.signals.status) &&
          !isRunWaitingOnUser(old.signals.status)
        )
          thread.runs.delete(otherId);
      }
    }
    return true;
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getActivity(botId: string, status?: string): LogoAvatarActivity {
      const known = activities.get(botId);
      // An idle observed chat cannot rule out public work in an unobserved group.
      // Background-only observations retain their existing privacy suppression.
      if (known && (known !== "idle" || backgroundOnly.has(botId))) return known;
      return logoAvatarStatusActivity(status);
    },
    hydrate(source: string, snapshot: LogoAvatarActivitySnapshot) {
      const thread = own(source, snapshot.threadId);
      // The feed starts here, so anything it or another feed sends from before is replay.
      thread.seen = Math.max(thread.seen, snapshot.cursor);
      if (snapshot.cursor <= thread.cursor) return;
      projectSnapshot(thread, snapshot);
    },
    reconcile(snapshot: LogoAvatarActivitySnapshot) {
      const thread = threads.get(snapshot.threadId);
      if (thread && snapshot.cursor > thread.cursor) projectSnapshot(thread, snapshot);
    },
    apply(source: string, event: LogoAvatarEvent) {
      if (event.type === "heartbeat") return;
      const thread = own(source, event.threadId);
      const live = event.seq > thread.seen;
      if (live) thread.seen = event.seq;
      const changed = live && observe(thread, event);
      if (projectEvent(thread, event) || changed) publish();
    },
    resetSource(source: string) {
      for (const threadId of sources.get(source) ?? []) {
        const thread = threads.get(threadId);
        if (!thread) continue;
        thread.owners.delete(source);
        if (thread.owners.size) continue;
        threads.delete(threadId);
      }
      sources.delete(source);
      publish();
    },
    clear() {
      threads.clear();
      sources.clear();
      liveRuns.clear();
      for (const botId of [...successes.keys()]) endSuccess(botId);
      publish();
    },
  };
}
