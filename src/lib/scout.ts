/* scout.ts — two players side by side from their top plays, and which of a pool's maps that speaks
 * for. An estimate: top plays show what someone is good at, not how a match goes. */
export interface ScoutPlay {
  beatmap?: number;
  /** stars without the mods */
  sr: number;
  acc: number;
  pp: number;
  mods: string[];
}

export interface ScoutLine {
  mod: string;
  n: number;
  /** what they're comfortable with: the mean of the upper half's stars */
  sr: number;
  acc: number;
  /** the mean of the three best */
  pp: number;
}

const PLAIN = new Set(["CL", "NF", "SD", "PF", "SO"]);
/** a play's kind as pools name them: NM, HD, HR, DT, or "FM" for anything mixed */
export function kindOf(mods: readonly string[]): string {
  const m = [...new Set(mods.filter((x) => !PLAIN.has(x)).map((x) => (x === "NC" ? "DT" : x)))].sort();
  if (!m.length) return "NM";
  if (m.includes("DT")) return "DT";
  if (m.includes("HR")) return "HR";
  return m.length === 1 && m[0] === "HD" ? "HD" : "FM";
}

const mean = (v: number[]): number => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);

export function scout(plays: readonly ScoutPlay[]): ScoutLine[] {
  const by = new Map<string, ScoutPlay[]>();
  for (const p of plays) by.set(kindOf(p.mods), [...(by.get(kindOf(p.mods)) ?? []), p]);
  return [...by]
    .map(([mod, v]) => {
      const srs = v.map((p) => p.sr).sort((a, b) => b - a);
      return { mod, n: v.length, sr: mean(srs.slice(0, Math.max(1, Math.ceil(srs.length / 2)))), acc: mean(v.map((p) => p.acc)), pp: mean(v.map((p) => p.pp).sort((a, b) => b - a).slice(0, 3)) };
    })
    .sort((a, b) => b.n - a.n);
}

/** What a player brings to a slot, in stars: how far it is within what they do with that mod. */
function brings(lines: readonly ScoutLine[], plays: readonly ScoutPlay[], slot: { kind: string; sr: number; beatmap?: number }): number {
  const all = lines.reduce((s, l) => s + l.n, 0) || 1;
  const usual = lines.reduce((s, l) => s + l.sr * l.n, 0) / all;
  const line = lines.find((l) => l.mod === slot.kind);
  // few plays with a mod say little: they count towards the player's average
  const own = line ? (line.sr * line.n + usual * 4) / (line.n + 4) : usual;
  // rarely picking a mod is a weakness of its own
  const rare = ["HR", "DT", "HD"].includes(slot.kind) ? 0.25 * (1 - Math.min(1, (line?.n ?? 0) / 8)) : 0;
  const played = slot.beatmap ? plays.find((p) => p.beatmap === slot.beatmap) : undefined;
  return own - slot.sr - rare + (played ? 0.3 : 0);
}

export interface Advice {
  slot: string;
  /** over 0: speaks for you */
  edge: number;
  say: "pick" | "ban" | "even";
}

export function advise(me: readonly ScoutPlay[], them: readonly ScoutPlay[], slots: readonly { slot: string; kind: string; sr: number; beatmap?: number }[]): Advice[] {
  const a = scout(me);
  const b = scout(them);
  return slots
    .map((s) => {
      const edge = brings(a, me, s) - brings(b, them, s);
      return { slot: s.slot, edge, say: "even" as Advice["say"] };
    })
    .sort((x, y) => y.edge - x.edge)
    .map((x, _, all) => {
      // against the pool's own middle: the better player still has a best and a worst map
      const mid = mean(all.map((y) => y.edge));
      return { ...x, say: x.edge - mid > 0.12 ? "pick" : x.edge - mid < -0.12 ? "ban" : "even" };
    });
}
