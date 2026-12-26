/* queue.ts: what plays next, and what did before. */
import type { RepeatMode } from "./types";

export interface Rules {
  shuffle: boolean;
  repeat: RepeatMode;
}

/** this many songs back can be gone */
const MOST = 100;

/** Beatmap sets in the order they were listed where the song was started. */
export class Queue {
  private list: number[] = [];
  private now: number | null = null;
  private past: number[] = [];
  /** shuffled, each comes once before any comes again */
  private heard = new Set<number>();
  /** the one drawn already; it stays until it's played */
  private drawn: number | null = null;

  constructor(private readonly random: () => number = Math.random) {}

  /** A set was picked, from a list, or from the one there is. */
  start(set: number, list?: readonly number[]): void {
    if (list || !this.list.includes(set)) {
      this.list = [...new Set(list ?? [set])];
      this.past = [];
      this.heard.clear();
      this.now = null;
    }
    this.go(set);
  }

  /** On to a set; the one before can be gone back to. */
  go(set: number): void {
    if (this.now !== null && this.now !== set) this.past = [...this.past, this.now].slice(-MOST);
    this.now = set;
    this.heard.add(set);
    if (this.drawn === set) this.drawn = null;
  }

  next({ shuffle, repeat }: Rules): number | null {
    const { list, now } = this;
    if (shuffle && list.length > 1) return this.draw();
    return list[now === null ? 0 : list.indexOf(now) + 1] ?? (repeat === "all" ? list[0] : undefined) ?? null;
  }

  private draw(): number {
    const others = this.list.filter((set) => set !== this.now);
    if (this.drawn !== null && others.includes(this.drawn)) return this.drawn;
    let left = others.filter((set) => !this.heard.has(set));
    if (!left.length) {
      this.heard.clear();
      left = others;
    }
    return (this.drawn = left[Math.floor(this.random() * left.length)]);
  }

  /** The set before, if there's one to go back to. */
  back(shuffle: boolean): number | null {
    const set = this.past.pop() ?? (shuffle || this.now === null ? undefined : this.list[this.list.indexOf(this.now) - 1]);
    if (set === undefined) return null;
    this.now = set;
    return set;
  }

  /** A set that can't be played. */
  drop(set: number): void {
    this.list = this.list.filter((other) => other !== set);
    if (this.drawn === set) this.drawn = null;
  }

  clear(): void {
    this.restore({ list: [], past: [], now: null });
  }

  save(): SavedQueue {
    const { list, past, now } = this;
    return { list, past, now };
  }

  restore({ list, past, now }: SavedQueue): void {
    Object.assign(this, { list, past, now, drawn: null });
    this.heard = new Set(now === null ? past : [...past, now]);
  }
}

export interface SavedQueue {
  list: number[];
  past: number[];
  now: number | null;
}
