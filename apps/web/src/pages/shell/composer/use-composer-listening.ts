import { useTimeout } from "@rakazo/chat-ui/hooks";
import { useCallback, useEffect, useState } from "react";
import { setWebListening } from "../../../lib/bots/logo-avatar-activity";

/** How long after the last keystroke the bot still looks like it is listening. */
export const COMPOSER_LISTENING_MS = 3000;

/**
 * Shows the bot of a direct chat listening while its person types to it. Call the returned
 * function from the person's own input only: a draft restored after a failed send, or
 * replaced by another composer, is not typing. Sending or clearing the draft stops it.
 */
export function useComposerListening(botId: string | undefined, draft: string): () => void {
  const [typing, setTyping] = useState(false);
  const [keystrokes, setKeystrokes] = useState(0);
  const hasText = draft.trim().length > 0;
  // An emptied draft ends the turn, so text coming back without typing does not resume it.
  if (typing && !hasText) setTyping(false);
  const listening = typing && hasText;
  useTimeout(() => setTyping(false), listening ? COMPOSER_LISTENING_MS : null, keystrokes);
  useEffect(() => {
    if (!botId || !listening) return;
    setWebListening(botId, true);
    return () => setWebListening(botId, false);
  }, [botId, listening]);
  return useCallback(() => {
    setTyping(true);
    setKeystrokes((count) => count + 1);
  }, []);
}
