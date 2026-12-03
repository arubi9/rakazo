import type { AvatarEyes, LogoAvatarActivity } from "@rakazo/core";
import { avatarEyeRects, avatarPhaseMs, botEyeTone, isLogoAvatarBusy } from "@rakazo/core";
import type { CSSProperties, RefObject } from "react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useAvatarMotionVisibility } from "./hooks/use-avatar-motion-visibility.js";
import { syncAvatarAnimations } from "./lib/sync-avatar-animations.js";
import { cn } from "./lib/utils.js";
import "./mascot-avatar.css";

/**
 * A body with bar eyes that is never quite still. One set of loops runs for its whole
 * life and each state only changes how far they move, so a new state blends in from
 * wherever the old one was. `pose` is a body path with the same commands as `body`,
 * which browsers that animate the CSS `d` property bend toward; Safari keeps `body`.
 */
export function MascotAvatar({
  color,
  seed,
  body,
  pose,
  viewBox,
  eyes,
  eyeTilt = 0,
  size,
  activity,
  className,
}: {
  color: string;
  seed: number;
  body: string;
  pose?: string;
  viewBox: string;
  eyes: AvatarEyes;
  eyeTilt?: number;
  size: number;
  activity: LogoAvatarActivity;
  className?: string;
}) {
  const still = size < 24;
  const { ref, visible, reducedMotion } = useAvatarMotionVisibility(!still);
  const moving = !still && !reducedMotion;
  const [minX, minY, width] = viewBox.split(" ").map(Number) as [number, number, number];
  const unit = width / ORGANIC_UNITS;
  // Copies of one bot move together; different bots blink and glance at different times.
  const phaseMs = avatarPhaseMs(seed);
  useLayoutEffect(() => {
    if (ref.current && moving) syncAvatarAnimations(ref.current, phaseMs);
  }, [ref, moving, phaseMs]);
  useAccent(ref, activity, moving, visible, unit);

  return (
    <svg
      ref={ref}
      viewBox={viewBox}
      aria-hidden="true"
      className={cn("rakazo-mascot-avatar overflow-visible select-none", className)}
      data-activity={activity}
      data-working={isLogoAvatarBusy(activity)}
      data-still={!moving}
      data-paused={!visible}
      // Inline size so a parent's icon sizing (Button sizes bare SVGs) cannot shrink it.
      style={
        {
          width: size,
          height: size,
          flex: "none",
          "--rakazo-mascot-unit": `${unit}px`,
          "--mascot-side": seed % 2 ? 1 : -1,
          // Bodies squash and lean from near their base; eyes blink about their centre.
          "--mascot-floor": `${minX + width / 2}px ${minY + width * 0.88}px`,
          "--mascot-eye-origin": `${(eyes.leftCx + eyes.rightCx) / 2}px ${eyes.cy}px`,
        } as CSSProperties
      }
    >
      <g className="rakazo-mascot-accent">
        <g className="rakazo-mascot-pose">
          <g className="rakazo-mascot-bob">
            <g className="rakazo-mascot-talk">
              <path
                className="rakazo-mascot-avatar-body"
                d={body}
                fill={color}
                style={
                  {
                    "--rakazo-mascot-d": pose ? `path("${pose}")` : undefined,
                    filter:
                      "drop-shadow(0 calc(2 * var(--rakazo-mascot-unit)) calc(3 * var(--rakazo-mascot-unit)) rgba(0,0,0,.34))",
                  } as CSSProperties
                }
              />
              <g transform={`rotate(${eyeTilt})`}>
                <g className="rakazo-mascot-gaze">
                  <g className="rakazo-mascot-glance">
                    <g className="rakazo-mascot-scan">
                      <g className="rakazo-mascot-eye-shape">
                        <g className={cn("rakazo-mascot-avatar-eyes", eyeFill(color))}>
                          {avatarEyeRects(eyes).map((rect) => (
                            <rect key={rect.x} {...rect} />
                          ))}
                        </g>
                      </g>
                    </g>
                  </g>
                </g>
              </g>
            </g>
          </g>
        </g>
      </g>
    </svg>
  );
}

const ORGANIC_UNITS = 120;

/** Eyes are cut-outs in the page color unless the body is nearly white or black. */
export function eyeFill(bodyHex: string): string {
  const tone = botEyeTone(bodyHex);
  if (tone === "dark") return "fill-foreground dark:fill-background";
  if (tone === "light") return "fill-background dark:fill-foreground";
  return "fill-background";
}

/**
 * One-shot reactions on entering a state: a hop when work arrives or finishes well, a
 * shake when it fails. Each adds to whatever is still playing, so nothing snaps. They pause
 * with the avatar's loops, and stop when it must hold still or goes away.
 */
function useAccent(
  ref: RefObject<SVGSVGElement | null>,
  activity: LogoAvatarActivity,
  moving: boolean,
  visible: boolean,
  unit: number,
) {
  const previous = useRef(activity);
  const playing = useRef(new Set<Animation>());
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = activity;
    if (!moving || !visible || before === activity) return;
    const frames = accentFrames(before, activity, unit);
    const accent =
      frames &&
      ref.current
        ?.querySelector(".rakazo-mascot-accent")
        ?.animate?.(frames.keyframes, { ...frames.timing, composite: "add" });
    if (!accent) return;
    playing.current.add(accent);
    accent.onfinish = () => playing.current.delete(accent);
  }, [ref, activity, moving, visible, unit]);
  useEffect(() => {
    for (const accent of playing.current) {
      if (moving && visible) accent.play();
      else if (moving) accent.pause();
      else {
        accent.cancel();
        playing.current.delete(accent);
      }
    }
  }, [moving, visible]);
  useEffect(() => {
    const accents = playing.current;
    return () => {
      for (const accent of accents) accent.cancel();
    };
  }, []);
}

const RESTING = new Set<LogoAvatarActivity>(["idle", "listening"]);

function accentFrames(before: LogoAvatarActivity, now: LogoAvatarActivity, unit: number) {
  const px = (value: number) => `${value * unit}px`;
  const hop = (height: number, duration: number) => ({
    keyframes: [
      { transform: "none" },
      { transform: `scale(1.06, 0.92)`, offset: 0.18 },
      { transform: `translateY(${px(-height)}) scale(0.96, 1.05)`, offset: 0.48 },
      { transform: `scale(1.04, 0.96)`, offset: 0.78 },
      { transform: "none" },
    ],
    timing: { duration, easing: "ease-out" },
  });
  if (now === "success") return hop(9, 620);
  if (now === "error")
    return {
      keyframes: [0, -3, 3, -2, 2, -1, 0].map((x) => ({ transform: `translateX(${px(x)})` })),
      timing: { duration: 460, easing: "ease-out" },
    };
  if (RESTING.has(before) && isLogoAvatarBusy(now)) return hop(5, 480);
  return null;
}
