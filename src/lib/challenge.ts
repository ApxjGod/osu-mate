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

/** A difficulty in a normal osu! link: /beatmaps/1, /b/1 or /beatmapsets/2#osu/1. */
export function readMapLink(text: string): number | null {
  const m = /^https?:\/\/osu\.ppy\.sh\/(?:(?:beatmaps|b)\/|beatmapsets\/\d{1,10}\/?#(?:osu|taiko|fruits|mania)\/)(\d{1,10})(?:[/?#].*)?$/.exec(text.trim());
  return m && Number(m[1]) > 0 ? Number(m[1]) : null;
}

/** Who a pasted name or profile link means, as osu! is asked: a name, or "#id". */
export function readWho(text: string): string {
  const m = /^https?:\/\/osu\.ppy\.sh\/(?:users|u)\/([^/?#]+)/.exec(text.trim());
  if (!m) return text.trim();
  if (/^\d{1,10}$/.test(m[1])) return `#${m[1]}`;
  try {
    return decodeURIComponent(m[1]).replace(/^@/, "");
  } catch {
    return m[1];
  }
}

interface Person { id: number; name: string }

/** The friend a challenge belongs to: the one it was added for, else the one it says it's from. */
export function ownerOf(c: { from: string; friend?: number }, friends: readonly Person[]): number | null {
  if (c.friend !== undefined && friends.some((f) => f.id === c.friend)) return c.friend;
  return friends.find((f) => sameName(f.name, c.from))?.id ?? null;
}

/** Whether two osu! names are one player's (osu! takes _ and a space for the same). */
export function sameName(a: string | undefined, b: string | undefined): boolean {
  const plain = (s = "") => s.trim().toLowerCase().replace(/_/g, " ");
  return plain(a) !== "" && plain(a) === plain(b);
}

/** Whether a play answers it: those mods, at least that accuracy. */
export const beats = (c: Pick<Challenge, "acc" | "mods">, p: { acc: number; mods?: string[]; failed?: boolean }): boolean =>
  !p.failed && p.acc >= c.acc && c.mods.every((m) => p.mods?.includes(m));
