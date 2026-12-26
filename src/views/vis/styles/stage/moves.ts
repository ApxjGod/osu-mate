/* moves.ts: how things move on the stage. Times are in seconds. */

export const clamp = (value: number): number => Math.max(0, Math.min(1, value));
/** Fast, then slower and slower. */
export const arrive = (x: number): number => 1 - (1 - clamp(x)) ** 3;
export const leave = (x: number): number => clamp(x) ** 2;
/** Slow at both ends. */
export const pass = (x: number): number => (1 - Math.cos(Math.PI * clamp(x))) / 2;

/** Something on a spring: it can be pushed, and swings until it's where it belongs. */
export class Spring {
  at = 0;
  private speed = 0;

  /** `quick`: how many swings a second, about; `calm`: 1 doesn't swing at all. */
  constructor(
    private readonly quick: number,
    private readonly calm: number,
  ) {}

  push(far: number): void {
    this.speed += far * this.quick * TAU * 1.7;
  }

  step(dt: number, goal = 0): number {
    const pace = this.quick * TAU;
    for (let left = Math.min(dt, 0.25); left > 0; left -= 0.004) {
      const step = Math.min(left, 0.004);
      this.speed += ((goal - this.at) * pace ** 2 - this.speed * 2 * this.calm * pace) * step;
      this.at += this.speed * step;
    }
    return this.at;
  }

  still(goal = 0): boolean {
    return Math.abs(this.at - goal) < 1e-4 && Math.abs(this.speed) < 1e-3;
  }

  reset(): void {
    this.at = this.speed = 0;
  }
}
const TAU = Math.PI * 2;

/** A lamp that comes on: it tries once, and stays on the second time. */
export function ignite(x: number): number {
  if (x < 0.3) return clamp(x / 0.3) * 0.85;
  return x < 0.45 ? 0.3 : 0.3 + 0.7 * clamp((x - 0.45) / 0.55);
}

/** How much light is missing `ago` seconds after something hit the wires. */
export function flicker(ago: number): number {
  if (ago < 0 || ago >= 0.17) return 0;
  const steps = [1, 0.15, 0.65, 0.4, 0.15];
  return steps[Math.floor((ago / 0.17) * steps.length)];
}

/** Two beats close together, on the song's beat, or 76 times a minute without one. */
export function heartbeat(beat: { phase: number; length: number; bpm: number; key: number } | null, now: number): number {
  // in a fast song on every other beat
  const every = beat && beat.bpm > 135 ? 2 : 1;
  const ms = beat ? (beat.phase + (every === 2 ? Math.abs(beat.key % 2) : 0)) * beat.length : (now * 1000) % (60_000 / 76);
  const thump = (at: number, long: number): number => Math.exp(-(((ms - at) / (ms < at ? long * 0.3 : long)) ** 2));
  return Math.min(1, thump(0, 60) + thump(210, 75) * 0.6);
}
