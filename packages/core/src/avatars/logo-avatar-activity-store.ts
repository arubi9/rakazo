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

const isRunSettled = (status: string) =>
  status === "completed" || status === "cancelled" || status === "failed";

/** How long a live, tool-using completion shows as success before the bot rests. */
export const LOGO_AVATAR_SUCCESS_MS = 2000;

/** Unfinished tool-using runs remembered while their feed may be detached. */
export const LOGO_AVATAR_TOOL_RUN_LIMIT = 256;

/**
 * Per-app live activity projection. Sources own thread lifetimes, while one cursor
 * per thread deduplicates overlapping chat/call feeds. Snapshots and reconnects
 * discard live provider/tool/composing detail: old events never become current activity.
 * Two live facts outlive them. Which unfinished foreground runs called a tool, so the first
 * live completion of one celebrates even after a snapshot overtook the stream; and that
 * success, held until its deadline, the bot's next foreground run or outcome, or its thread
 * being cleared or dropped.
 */
export function createLogoAvatarActivityStore() {
  const threads = new Map<
    string,
    {
      cursor: number;
      owners: Set<string>;
      runs: Map<string, { signals: LogoAvatarSignals; stamp: number }>;
      idleBots: Set<string>;
    }
  >();
  const sources = new Map<string, Set<string>>();
  const listeners = new Set<() => void>();
  let activities = new Map<string, LogoAvatarActivity>();
  let backgroundOnly = new Set<string>();
  let stamp = 0;
  const toolRuns = new Map<string, { botId: string; threadId: string }>();
  const successes = new Map<
    string,
    { runId: string; threadId: string; timer: ReturnType<typeof setTimeout> }
  >();
  const endSuccess = (botId: string) => {
    clearTimeout(successes.get(botId)?.timer);
    successes.delete(botId);
  };
  const dropThreadSuccess = (threadId: string) => {
    for (const [botId, success] of successes) if (success.threadId === threadId) endSuccess(botId);
  };
  const forgetThread = (threadId: string) => {
    dropThreadSuccess(threadId);
    for (const [runId, run] of toolRuns) if (run.threadId === threadId) toolRuns.delete(runId);
  };
  const rememberTools = (runId: string, botId: string, threadId: string) => {
    toolRuns.delete(runId);
    toolRuns.set(runId, { botId, threadId });
    // ponytail: keeps the 256 most recent unfinished tool-using runs; one whose feed stays
    // detached past that finishes without a success. Raise it if clients watch more at once.
    if (toolRuns.size > LOGO_AVATAR_TOOL_RUN_LIMIT) toolRuns.delete(toolRuns.keys().next().value!);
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
  /** The first live completion of a remembered run, however late, shows success once. */
  const celebrate = (runId: string) => {
    const run = toolRuns.get(runId);
    if (!run) return;
    toolRuns.delete(runId);
    if (busyElsewhere(run.botId, runId)) return;
    endSuccess(run.botId);
    const timer = setTimeout(() => {
      if (successes.get(run.botId)?.runId !== runId) return;
      successes.delete(run.botId);
      publish();
    }, LOGO_AVATAR_SUCCESS_MS);
    successes.set(run.botId, { runId, threadId: run.threadId, timer });
    publish();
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
      thread = { cursor: -1, owners: new Set(), runs: new Map(), idleBots: new Set() };
      threads.set(threadId, thread);
    }
    thread.owners.add(source);
    const owned = sources.get(source) ?? new Set<string>();
    owned.add(threadId);
    sources.set(source, owned);
    return thread;
  };
  const projectSnapshot = (
    thread: NonNullable<ReturnType<typeof threads.get>>,
    snapshot: LogoAvatarActivitySnapshot,
  ) => {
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
      if (snapshot.cursor <= thread.cursor) return;
      projectSnapshot(thread, snapshot);
    },
    reconcile(snapshot: LogoAvatarActivitySnapshot) {
      const thread = threads.get(snapshot.threadId);
      if (thread && snapshot.cursor > thread.cursor) projectSnapshot(thread, snapshot);
    },
    apply(source: string, event: LogoAvatarEvent) {
      if (event.type === "heartbeat") return;
      // A run's end counts even when a snapshot already moved the cursor past it.
      if (event.runId && event.type === "run.completed") celebrate(event.runId);
      else if (event.runId && (event.type === "run.cancelled" || event.type === "run.failed"))
        toolRuns.delete(event.runId);
      const thread = own(source, event.threadId);
      if (event.seq <= thread.cursor) return;
      thread.cursor = event.seq;
      if (event.type === "thread.cleared") {
        forgetThread(event.threadId);
        for (const run of thread.runs.values()) thread.idleBots.add(run.signals.botId);
        if (event.botId) thread.idleBots.add(event.botId);
        thread.runs.clear();
        publish();
        return;
      }
      if (!event.botId || !event.runId) return;
      const previous = thread.runs.get(event.runId);
      // A missed run start/absent snapshot has unknown provenance, including whether
      // it is background work. Keep the status fallback generic until reconciled.
      if (!previous && event.type !== "run.started") return;
      const signals = reduceLogoAvatarSignals(
        previous?.signals ?? initialLogoAvatarSignals(event.botId),
        event,
      );
      if (previous?.signals === signals) return;
      thread.idleBots.delete(event.botId);
      thread.runs.set(event.runId, { signals, stamp: ++stamp });
      const botId = event.botId;
      const runId = event.runId;
      // A newer foreground run, or another run's outcome, replaces the bot's success.
      const ended = signals.status !== previous?.signals.status && isRunSettled(signals.status);
      if (
        (event.type === "run.started" || ended) &&
        !signals.background &&
        successes.get(botId)?.runId !== runId
      )
        endSuccess(botId);
      if (event.type === "agent.tool.called" && !signals.background)
        rememberTools(runId, botId, event.threadId);
      if (!isRunWorking(signals.status) && !isRunWaitingOnUser(signals.status)) {
        for (const [otherId, old] of thread.runs) {
          if (
            otherId !== runId &&
            old.signals.botId === event.botId &&
            old.signals.background === signals.background &&
            !isRunWorking(old.signals.status) &&
            !isRunWaitingOnUser(old.signals.status)
          )
            thread.runs.delete(otherId);
        }
      }
      publish();
    },
    resetSource(source: string) {
      for (const threadId of sources.get(source) ?? []) {
        const thread = threads.get(threadId);
        if (!thread) continue;
        thread.owners.delete(source);
        if (thread.owners.size) continue;
        threads.delete(threadId);
        dropThreadSuccess(threadId);
      }
      sources.delete(source);
      publish();
    },
    clear() {
      threads.clear();
      sources.clear();
      toolRuns.clear();
      for (const botId of [...successes.keys()]) endSuccess(botId);
      publish();
    },
  };
}
