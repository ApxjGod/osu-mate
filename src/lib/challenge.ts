/* challenge.ts — "beat this": a normal osu! link with the score to beat behind the #, so it opens
 * for anyone, and osu!mate reads the rest when it's pasted. Nothing goes through a server. */
export interface Challenge {
  beatmap: number;
  /** 0–1 */
  acc: number;
  mods: string[];
  from: string;
}

const LINK = /https:\/\/osu\.ppy\.sh\/beatmaps\/(\d{1,10})#osumate=(\d{1,3}(?:\.\d{1,2})?)~([A-Z0-9]{0,16})~([A-Za-z0-9_%.[\]-]{0,90})/;

export const challengeLink = (c: Challenge): string =>
  // whole hundredths, rounded down: nobody has to beat a digit they can't see
  `https://osu.ppy.sh/beatmaps/${c.beatmap}#osumate=${(Math.floor(c.acc * 10_000 + 1e-6) / 100).toFixed(2)}~${c.mods.join("")}~${encodeURIComponent(c.from)}`;

export function readChallenge(text: string): Challenge | null {
  const m = LINK.exec(text);
  if (!m) return null;
  const acc = Number(m[2]) / 100;
  if (!(acc > 0 && acc <= 1) || m[3].length % 2) return null;
  let from = m[4];
  try {
    from = decodeURIComponent(from);
  } catch {
    // half an escape: the name as it came
  }
  return { beatmap: Number(m[1]), acc, mods: m[3].match(/../g) ?? [], from: from.slice(0, 30) };
}

/** Whether a play answers it: those mods, at least that accuracy. */
export const beats = (c: Pick<Challenge, "acc" | "mods">, p: { acc: number; mods?: string[]; failed?: boolean }): boolean =>
  !p.failed && p.acc >= c.acc && c.mods.every((m) => p.mods?.includes(m));
