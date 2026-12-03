import { useTimeout } from "@rakazo/chat-ui/hooks";
import { useEffect, useState } from "react";
import { setWebListening } from "../../../lib/bots/logo-avatar-activity";

/** How long after the last keystroke the bot still looks like it is listening. */
export const COMPOSER_LISTENING_MS = 3000;

/**
 * Shows the bot of a direct chat listening while its person types to it. Only an edit
 * counts: opening a chat with a saved draft does not, and sending or clearing it stops.
 */
export function useComposerListening(botId: string | undefined, draft: string) {
  const [seen, setSeen] = useState(draft);
  const [typing, setTyping] = useState(false);
  if (seen !== draft) {
    setSeen(draft);
    setTyping(draft.trim().length > 0);
  }
  useTimeout(() => setTyping(false), typing ? COMPOSER_LISTENING_MS : null, draft);
  useEffect(() => {
    if (!botId || !typing) return;
    setWebListening(botId, true);
    return () => setWebListening(botId, false);
  }, [botId, typing]);
}
