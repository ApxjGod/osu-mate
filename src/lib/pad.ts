/* pad.ts — a controller for the music while osu!mate is the window in front: A plays and pauses, the
 * shoulder buttons change the song, the D-pad seeks and changes the volume. Media keys work through
 * the system (player.ts). */
import { player } from "../player";
import { store } from "./store";

const EVERY = 60;
/** a held volume or seek button repeats after, then every (ms) */
const HOLD = 420;
const REPEAT = 130;

const DO: Record<number, { run: () => void; repeat?: boolean }> = {
  0: { run: () => player.toggle() },
  4: { run: () => player.prev() },
  5: { run: () => player.next() },
  12: { run: () => volume(0.05), repeat: true },
  13: { run: () => volume(-0.05), repeat: true },
  14: { run: () => skip(-5), repeat: true },
  15: { run: () => skip(5), repeat: true },
};
const volume = (by: number): void => player.setVolume(Math.max(0, Math.min(1, store.prefs.volume + by)));
const skip = (by: number): void => {
  const a = player.audio;
  if (a.duration) player.seek(Math.max(0, Math.min(0.999, (a.currentTime + by) / a.duration)));
};

let timer = 0;
/** per button: when it runs next (NaN: not held) */
const next = new Map<number, number>();

function poll(): void {
  const pads = navigator.getGamepads().filter((p): p is Gamepad => !!p?.connected && p.mapping === "standard");
  if (!pads.length) return stop();
  // held buttons from before the window came to the front don't count
  const ok = store.prefs.controller !== false && document.hasFocus();
  const now = performance.now();
  for (const [k, d] of Object.entries(DO)) {
    const b = +k;
    const held = pads.some((p) => p.buttons[b]?.pressed);
    const at = next.get(b);
    if (!held) next.delete(b);
    else if (at === undefined) {
      next.set(b, ok && d.repeat ? now + HOLD : Infinity);
      if (ok) d.run();
    } else if (ok && now >= at) {
      next.set(b, now + REPEAT);
      d.run();
    }
  }
}
function stop(): void {
  clearInterval(timer);
  timer = 0;
  next.clear();
}

/** Nothing runs until a controller is there. */
export function initPad(): void {
  const start = () => (timer ||= window.setInterval(poll, EVERY));
  window.addEventListener("gamepadconnected", start);
  if (navigator.getGamepads?.().some(Boolean)) start();
}
