import "../../src/styles.css";
import type { LogoAvatarActivity } from "@rakazo/core";
import { BotAvatar } from "@rakazo/ui-web";
import { useState } from "react";
import { createRoot } from "react-dom/client";

const states: LogoAvatarActivity[] = [
  "idle",
  "listening",
  "thinking",
  "talking",
  "working",
  "reading",
  "writing",
  "computer",
  "waiting",
  "success",
  "error",
];
const portrait = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="#a9d6e8"/><circle cx="24" cy="22" r="11" fill="#d7a17d"/><path d="M4 48c2-10 9-15 20-15s18 5 20 15" fill="#31465d"/></svg>',
)}`;
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark";

/** One organic bot in every state, then the other avatar kinds, then a pose switcher. */
function Character() {
  const [state, setState] = useState<LogoAvatarActivity>("idle");
  return (
    <main className="character">
      <section className="states" data-testid="organic-states">
        {states.map((activity) => (
          <figure key={activity} data-state={activity}>
            <BotAvatar color="#8B5CF6" identity="character-bot" activity={activity} size={96} />
            <BotAvatar color="#8B5CF6" identity="character-bot" activity={activity} size={36} />
            <figcaption>{activity}</figcaption>
          </figure>
        ))}
      </section>
      <section className="kinds" data-testid="other-kinds">
        {(["idle", "listening", "working", "waiting", "success", "error"] as const).map(
          (activity) => (
            <figure key={activity} data-state={activity}>
              <BotAvatar
                color="#22C55E::shape_2"
                identity="shape-bot"
                activity={activity}
                size={56}
              />
              <BotAvatar
                color="#F97316"
                avatarSet="rakazo"
                identity="logo-bot"
                activity={activity}
                size={56}
              />
              <BotAvatar color={portrait} identity="photo-bot" activity={activity} size={56} />
              <figcaption>{activity}</figcaption>
            </figure>
          ),
        )}
      </section>
      <section className="switcher" data-testid="switcher">
        <BotAvatar color="#3B82F6" identity="switch-bot" activity={state} size={120} />
        <BotAvatar
          color="#F97316"
          avatarSet="rakazo"
          identity="switch-logo"
          activity={state}
          size={120}
        />
        <BotAvatar color={portrait} identity="switch-photo" activity={state} size={120} />
        <div>
          {states.map((activity) => (
            <button key={activity} type="button" onClick={() => setState(activity)}>
              {activity}
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}

/** Many idle bots at list size, for measuring what the idle motion costs. */
function Fleet({ count }: { count: number }) {
  return (
    <main className="fleet" data-testid="fleet">
      {Array.from({ length: count }, (_, index) => (
        <BotAvatar
          key={index}
          color="#8B5CF6"
          avatarSet={params.get("set") === "rakazo" ? "rakazo" : undefined}
          identity={`fleet-bot-${index}`}
          activity="idle"
          size={36}
        />
      ))}
    </main>
  );
}

const fleet = Number(params.get("fleet"));
createRoot(document.getElementById("root")!).render(
  fleet > 0 ? <Fleet count={Math.min(fleet, 500)} /> : <Character />,
);
