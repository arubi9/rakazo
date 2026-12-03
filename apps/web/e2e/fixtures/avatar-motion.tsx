import "../../src/styles.css";
import { BotAvatar } from "@rakazo/ui-web";
import { useState } from "react";
import { createRoot } from "react-dom/client";

const portrait = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#a9d6e8"/><stop offset="1" stop-color="#517d9c"/></linearGradient></defs><rect width="48" height="48" fill="url(#sky)"/><path d="M4 48c2-10 9-15 20-15s18 5 20 15" fill="#31465d"/><ellipse cx="24" cy="22" rx="11" ry="13" fill="#d7a17d"/><path d="M13 21c0-12 5-17 12-17s12 5 12 17c-4-4-7-7-12-7s-8 3-12 7" fill="#3c2d2a"/></svg>',
)}`;

function ToggleExample({
  color,
  identity,
  className,
}: {
  color: string;
  identity: string;
  className: string;
}) {
  const [working, setWorking] = useState(false);
  return (
    <div className="avatar-example">
      <BotAvatar
        color={color}
        identity={identity}
        size={120}
        status={working ? "running" : "idle"}
        className={className}
      />
      <button type="button" onClick={() => setWorking((value) => !value)}>
        {working ? "Working" : "Idle"}
      </button>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <>
    <div className="avatar-example">
      <BotAvatar
        color={portrait}
        identity="working-photo"
        size={120}
        status="running"
        className="avatar-working"
      />
      <span>Working</span>
    </div>
    <div className="avatar-example">
      <BotAvatar
        color={portrait}
        identity="idle-photo"
        size={120}
        status="idle"
        className="avatar-idle"
      />
      <span>Idle</span>
    </div>
    <div className="avatar-example">
      <BotAvatar
        color={portrait}
        identity="waiting-photo"
        size={120}
        activity="waiting"
        className="avatar-waiting"
      />
      <span>Waiting</span>
    </div>
    <div className="avatar-example">
      <BotAvatar
        color={portrait}
        identity="success-photo"
        size={120}
        activity="success"
        className="avatar-success"
      />
      <span>Success</span>
    </div>
    <div className="avatar-example">
      <BotAvatar
        color="#8B5CF6::shape_2"
        identity="working-shape"
        size={120}
        status="running"
        className="avatar-shape-working"
      />
      <span>Working shape</span>
    </div>
    <ToggleExample color={portrait} identity="toggle-photo" className="avatar-photo-toggle" />
    <ToggleExample color="#8B5CF6" identity="organic-fixture" className="avatar-organic" />
  </>,
);
