import type { ProductEvent } from "@rakazo/contracts";
import type { LogoAvatarActivitySnapshot } from "@rakazo/core";
import { createLogoAvatarActivityStore, listeningActivity } from "@rakazo/core";

/** Client-owned projection; clear when the authenticated identity changes. */
const projection = createLogoAvatarActivityStore();
let identity: string | null | undefined;
let epoch = 0;
let serial = 0;
/** The bot whose direct chat the person is typing in; this never leaves the browser. */
let listeningTo: string | null = null;
const listeningListeners = new Set<() => void>();
const currentSource = (source: string) =>
  !source.startsWith("web-avatar-") || source.startsWith(`web-avatar-${epoch}-`);
export const webLogoAvatarActivity = {
  ...projection,
  subscribe(listener: () => void) {
    listeningListeners.add(listener);
    const unsubscribe = projection.subscribe(listener);
    return () => {
      listeningListeners.delete(listener);
      unsubscribe();
    };
  },
  getActivity(botId: string, status?: string) {
    return listeningActivity(projection.getActivity(botId, status), listeningTo === botId);
  },
  apply(source: string, event: ProductEvent) {
    if (currentSource(source)) projection.apply(source, event);
  },
  hydrate(source: string, snapshot: LogoAvatarActivitySnapshot) {
    if (currentSource(source)) projection.hydrate(source, snapshot);
  },
  clear() {
    epoch++;
    projection.clear();
  },
};
/** Starts or stops showing `botId` listening; stopping leaves another bot's turn alone. */
export function setWebListening(botId: string, listening: boolean) {
  const next = listening ? botId : listeningTo === botId ? null : listeningTo;
  if (next === listeningTo) return;
  listeningTo = next;
  for (const listener of listeningListeners) listener();
}
export const newLogoAvatarActivitySource = () => `web-avatar-${epoch}-${++serial}`;

/** Settled auth only: a pending/unreachable session must not look like logout. */
export function syncWebLogoAvatarIdentity(userId: string | null) {
  if (identity === userId) return;
  identity = userId;
  webLogoAvatarActivity.clear();
}

/** Own activity only while this physical feed is connected; replay is filtered upstream. */
export async function openLogoAvatarActivityFeed(
  source: string,
  snapshot: LogoAvatarActivitySnapshot | null,
  cursor: number,
  signal: AbortSignal,
  connect: () => Promise<AsyncIterable<ProductEvent>>,
): Promise<AsyncIterable<ProductEvent>> {
  webLogoAvatarActivity.resetSource(source);
  if (snapshot)
    webLogoAvatarActivity.hydrate(source, {
      ...snapshot,
      cursor: Math.max(cursor, snapshot.cursor),
    });
  const clear = () => webLogoAvatarActivity.resetSource(source);
  signal.addEventListener("abort", clear, { once: true });
  let stream: AsyncIterable<ProductEvent>;
  try {
    stream = await connect();
  } catch (error) {
    signal.removeEventListener("abort", clear);
    clear();
    throw error;
  }
  return (async function* () {
    try {
      for await (const event of stream) yield event;
    } finally {
      signal.removeEventListener("abort", clear);
      clear();
    }
  })();
}
