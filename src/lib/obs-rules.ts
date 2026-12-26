/* obs-rules.ts: when OBS gets another scene and which tries become clips. Only the deciding is here; it's done in
 * views/obs-control.ts. */
import { STATE, type TosuNow } from "./tosu";

/** What osu! shows, as the user can have a scene for each. */
export const OSU_SCENES = ["select", "play", "results", "closed"] as const;
export type OsuScene = (typeof OSU_SCENES)[number];

export function sceneOf(now: TosuNow | null): OsuScene {
  if (!now) return "closed";
  return now.state === STATE.play ? "play" : now.state === STATE.resultScreen ? "results" : "select";
}

/** ms osu! has to show it for that: between two maps it passes through others for a moment */
export const HOLD: Record<OsuScene, number> = { play: 350, results: 600, select: 900, closed: 3000 };

/** Says once for each thing osu! shows what OBS should show, if anything. */
export class SceneRules {
  private shown: { scene: OsuScene; since: number; decided: boolean } | null = null;

  /** `current` is OBS's scene now, null if it isn't known; `scenes` the user's for each, "" for none. */
  decide(scene: OsuScene, now: number, current: string | null, scenes: Record<OsuScene, string>): string | null {
    if (this.shown?.scene !== scene) this.shown = { scene, since: now, decided: false };
    if (this.shown.decided || now - this.shown.since < HOLD[scene]) return null;
    this.shown.decided = true;
    // any other scene was picked by hand, such as for a break, and stays
    const ours = !current || Object.values(scenes).includes(current);
    return ours && scenes[scene] !== current && scenes[scene] ? scenes[scene] : null;
  }

  /** Decides again, also about what's there already. */
  reset(): void {
    this.shown = null;
  }
}

/** Why a try is worth a clip: a full combo, the best on its map, or just about passed. */
export type ClipReason = "fc" | "best" | "close";

export interface ClipFacts {
  pass: boolean;
  misses: number;
  newBest: boolean;
  /** of 1, if it's known */
  leastHealth: number | null;
  /** since the last pass */
  failsBefore: number;
}
/** a pass is a close one with less health than this at some time, or after so many fails */
const CLOSE = { health: 0.1, fails: 3 };

/** The best reason among those that are wanted. */
export function clipReason({ pass, misses, newBest, leastHealth, failsBefore }: ClipFacts, wanted: Record<ClipReason, boolean>): ClipReason | null {
  const reasons: Record<ClipReason, boolean> = {
    fc: misses === 0,
    best: newBest,
    close: (leastHealth ?? 1) < CLOSE.health || failsBefore >= CLOSE.fails,
  };
  return (pass && (["fc", "best", "close"] as const).find((reason) => wanted[reason] && reasons[reason])) || null;
}

/** A file's name: "Title [Version] FC 2026-12-25 21-05-33" */
export function clipName(title: string, version: string, reason: string, at: Date): string {
  const two = (...parts: number[]): string => parts.map((part) => `${part}`.padStart(2, "0")).join("-");
  const when = `${two(at.getFullYear(), at.getMonth() + 1, at.getDate())} ${two(at.getHours(), at.getMinutes(), at.getSeconds())}`;
  return [title, version && `[${version}]`, reason, when].filter(Boolean).join(" ");
}
