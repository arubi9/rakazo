import type { CompletedRun, Run } from "@rakazo/contracts";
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
  completedRuns?: readonly CompletedRun[];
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
  "waiting",
  "working",
  "thinking",
  "talking",
  "reading",
  "writing",
  "computer",
];

/** How long a tool-using completion shows as success before the bot rests. */
export const LOGO_AVATAR_SUCCESS_MS = 2000;

type Thread = {
  cursor: number;
  owners: Set<string>;
  runs: Map<string, { signals: LogoAvatarSignals; stamp: number }>;
  idleBots: Set<string>;
};
const isActive = (status: string) => isRunWorking(status) || isRunWaitingOnUser(status);
/** Snapshots report a completion for 60s, so a run left in a closed chat longer cannot celebrate. */
const DETACHED_WATCH_MS = 90_000;

/**
 * Per-app live activity projection. Sources own thread lifetimes, while one cursor
 * per thread deduplicates overlapping chat/call feeds. Snapshots and reconnects
 * discard live provider/tool/composing detail: old events never become current activity.
 * A foreground run seen going, live or in a snapshot, shows success when a live event or a
 * later snapshot says it completed after using tools. The success lasts until its deadline,
 * the bot's next foreground run or another run's outcome, its thread being cleared, or `clear()`.
 */
export function createLogoAvatarActivityStore() {
  const threads = new Map<string, Thread>();
  const sources = new Map<string, Set<string>>();
  const listeners = new Set<() => void>();
  let activities = new Map<string, LogoAvatarActivity>();
  let backgroundOnly = new Set<string>();
  let stamp = 0;
  /** Foreground runs seen going, by run id, with their place and when no chat showed it. */
  const watched = new Map<string, { botId: string; threadId: string; detachedAt?: number }>();
  const successes = new Map<
    string,
    { runId: string; threadId: string; timer: ReturnType<typeof setTimeout> }
  >();
  const endSuccess = (botId: string) => {
    const success = successes.get(botId);
    if (!success) return;
    clearTimeout(success.timer);
    successes.delete(botId);
  };
  const watch = (runId: string, botId: string, threadId: string) => {
    watched.delete(runId);
    watched.set(runId, { botId, threadId });
    // ponytail: the 100 runs most recently seen going; raise it if a client watches more at once.
    if (watched.size > 100) watched.delete(watched.keys().next().value!);
    if (successes.get(botId)?.runId !== runId) endSuccess(botId);
  };
  /** A watched run's outcome; the server's tool flag decides whether it celebrates. */
  const settle = (runId: string, botId: string, celebrates: boolean) => {
    const threadId = watched.get(runId)?.threadId;
    if (threadId === undefined) {
      // The server no longer backs a success it once did: its thread was cleared.
      if (!celebrates && successes.get(botId)?.runId === runId) endSuccess(botId);
      return;
    }
    watched.delete(runId);
    endSuccess(botId);
    if (!celebrates) return;
    const timer = setTimeout(() => {
      successes.delete(botId);
      publish();
    }, LOGO_AVATAR_SUCCESS_MS);
    successes.set(botId, { runId, threadId, timer });
  };
  /**
   * Follows a live event's run lifecycle and reports whether it may change what shows. An owed
   * event, at or below a snapshot's cursor, still ends a run or clears its thread: the snapshot
   * may have left that run out, but it never starts one.
   */
  const follow = (thread: Thread, event: LogoAvatarEvent, owed: boolean): boolean => {
    if (event.type === "thread.cleared") {
      for (const [runId, run] of watched)
        if (run.threadId === event.threadId) watched.delete(runId);
      for (const [botId, success] of successes)
        if (success.threadId === event.threadId) endSuccess(botId);
      return true;
    }
    const { botId, runId } = event;
    if (!botId || !runId) return false;
    if (event.type === "run.started") {
      if (owed) return false;
      if (!isBackgroundRunTrigger(String(event.payload.trigger ?? "")))
        watch(runId, botId, event.threadId);
      return true;
    }
    if (
      event.type !== "run.completed" &&
      event.type !== "run.cancelled" &&
      event.type !== "run.failed"
    )
      return false;
    if (event.type === "run.completed") {
      // An older worker sends no flag: the run stays watched for a snapshot to settle.
      if (typeof event.payload.usedTools !== "boolean") return false;
      settle(runId, botId, event.payload.usedTools);
    } else if (watched.has(runId)) settle(runId, botId, false);
    // A newer run stopping before it was seen going still replaces the success.
    else if (!thread.runs.get(runId)?.signals.background && successes.get(botId)?.runId !== runId)
      endSuccess(botId);
    return true;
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
      const active = foreground.filter(({ signals }) => isActive(signals.status));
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
      thread = { cursor: -1, owners: new Set(), runs: new Map(), idleBots: new Set() };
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
    const shown = [...(snapshot.run ? [snapshot.run] : []), ...(snapshot.activeRuns ?? [])];
    // Outcomes first, so a newer run going in the same snapshot still ends the success.
    for (const run of snapshot.completedRuns ?? [])
      settle(run.id, run.botId, run.usedTools === true);
    for (const run of shown) if (!isActive(run.status)) settle(run.id, run.botId, false);
    for (const run of shown) {
      const background = isBackgroundRunTrigger(run.trigger);
      if (isActive(run.status) && !background) watch(run.id, run.botId, snapshot.threadId);
      thread.runs.set(run.id, {
        signals: {
          ...initialLogoAvatarSignals(run.botId),
          runId: run.id,
          status: run.status,
          cursor: snapshot.cursor,
          background,
        },
        stamp: ++stamp,
      });
    }
    // A run it leaves out while showing another run of its bot here has ended or been overtaken.
    const going = new Set(shown.filter((run) => isActive(run.status)).map((run) => run.id));
    // Every completed run a snapshot reports is foreground.
    const bots = new Set([
      ...(snapshot.completedRuns ?? []).map((run) => run.botId),
      ...shown.filter((run) => !isBackgroundRunTrigger(run.trigger)).map((run) => run.botId),
    ]);
    for (const [runId, run] of watched)
      if (run.threadId === snapshot.threadId && !going.has(runId) && bots.has(run.botId))
        watched.delete(runId);
    publish();
  };
  /** Moves the shown activity to a live event and reports whether it changed. */
  const projectEvent = (thread: Thread, event: LogoAvatarEvent): boolean => {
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
    if (!isActive(signals.status)) {
      for (const [otherId, old] of thread.runs) {
        if (
          otherId !== event.runId &&
          old.signals.botId === event.botId &&
          old.signals.background === signals.background &&
          !isActive(old.signals.status)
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
      if (snapshot.cursor > thread.cursor) projectSnapshot(thread, snapshot);
    },
    reconcile(snapshot: LogoAvatarActivitySnapshot) {
      const thread = threads.get(snapshot.threadId);
      if (thread && snapshot.cursor > thread.cursor) projectSnapshot(thread, snapshot);
    },
    apply(source: string, event: LogoAvatarEvent) {
      if (event.type === "heartbeat") return;
      const thread = own(source, event.threadId);
      if (event.seq <= thread.cursor) {
        if (follow(thread, event, true)) publish();
        return;
      }
      thread.cursor = event.seq;
      const followed = follow(thread, event, false);
      if (projectEvent(thread, event) || followed) publish();
    },
    resetSource(source: string) {
      const now = Date.now();
      for (const [runId, run] of watched)
        if (now - (run.detachedAt ?? now) > DETACHED_WATCH_MS) watched.delete(runId);
      for (const threadId of sources.get(source) ?? []) {
        const thread = threads.get(threadId);
        if (!thread) continue;
        thread.owners.delete(source);
        if (thread.owners.size) continue;
        threads.delete(threadId);
        for (const run of watched.values()) if (run.threadId === threadId) run.detachedAt ??= now;
      }
      sources.delete(source);
      publish();
    },
    clear() {
      threads.clear();
      sources.clear();
      watched.clear();
      for (const botId of [...successes.keys()]) endSuccess(botId);
      publish();
    },
  };
}
