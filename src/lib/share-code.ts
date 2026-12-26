/* share-code.ts — things to send to friends as a line of text: a collection (its name and osu!'s ids
 * of its sets and difficulties, squeezed), or a club's three maps of the week. Nothing is uploaded;
 * pasted into osu!mate it's taken in. */
const MOST = 5000;

const b64 = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** ids in order, each as the step from the one before, seven bits to a byte */
function pack(list: readonly number[]): string {
  const ids = [...new Set(list.filter((x) => Number.isInteger(x) && x > 0 && x < 2 ** 31))].sort((a, b) => a - b).slice(0, MOST);
  const bytes: number[] = [];
  let last = 0;
  for (const id of ids) {
    let d = id - last;
    last = id;
    while (d > 127) {
      bytes.push((d & 127) | 128);
      d = Math.floor(d / 128);
    }
    bytes.push(d);
  }
  return b64(Uint8Array.from(bytes));
}

function unpack(s: string): number[] {
  const ids: number[] = [];
  let last = 0;
  let d = 0;
  let shift = 1;
  for (const b of unb64(s)) {
    d += (b & 127) * shift;
    if (b & 128) {
      shift *= 128;
      continue;
    }
    last += d;
    if (d > 0 && last < 2 ** 31) ids.push(last);
    d = 0;
    shift = 1;
  }
  return ids.slice(0, MOST);
}

const packName = (name: string): string => b64(new TextEncoder().encode([...name].slice(0, 80).join("")));
const unpackName = (s: string): string => new TextDecoder().decode(unb64(s)).replace(/\p{Cc}/gu, " ").trim();

export interface Shared {
  name: string;
  sets: number[];
  /** the difficulties */
  ids: number[];
}

export const writeCollection = (c: Shared): string => `osumate-collection:1:${packName(c.name)}:${pack(c.sets)}:${pack(c.ids)}`;

export function readCollection(text: string): Shared | null {
  const m = /osumate-collection:1:([A-Za-z0-9_-]{1,500}):([A-Za-z0-9_-]{1,40000}):([A-Za-z0-9_-]{1,40000})/.exec(text);
  if (!m) return null;
  try {
    const c = { name: unpackName(m[1]), sets: unpack(m[2]), ids: unpack(m[3]) };
    return c.name && c.ids.length ? c : null;
  } catch {
    return null;
  }
}

export interface Club {
  name: string;
  /** its Monday, unix ms */
  week: number;
  mode: number;
  maps: { beatmap: number; set: number }[];
}

export const writeClub = (c: Club): string => `osumate-club:1:${packName(c.name)}:${Math.round(c.week / 1000)}:${c.mode}:${c.maps.map((m) => `${m.set}-${m.beatmap}`).join(".")}`;

export function readClub(text: string): Club | null {
  const m = /osumate-club:1:([A-Za-z0-9_-]{1,500}):(\d{9,11}):([0-3]):((?:\d{1,10}-\d{1,10}\.){2}\d{1,10}-\d{1,10})(?!\d)/.exec(text);
  if (!m) return null;
  try {
    const maps = m[4].split(".").map((x) => x.split("-").map(Number)).map(([set, beatmap]) => ({ set, beatmap }));
    const name = unpackName(m[1]);
    return name && maps.every((x) => x.set > 0 && x.beatmap > 0) ? { name, week: Number(m[2]) * 1000, mode: Number(m[3]), maps } : null;
  } catch {
    return null;
  }
}

export interface Standing {
  name: string;
  scores: ({ acc: number; score: number; mods: string[] } | null)[];
  points: number;
}

/** Who leads: on each map the best score gets as many points as there are people, the next one less. */
export function rankClub(people: { name: string; scores: Standing["scores"] }[]): Standing[] {
  const out = people.map((p) => ({ ...p, points: 0 }));
  const n = Math.max(0, ...people.map((p) => p.scores.length));
  for (let i = 0; i < n; i++) {
    const on = out.filter((p) => p.scores[i]);
    for (const p of on) p.points += people.length - on.filter((q) => q.scores[i]!.score > p.scores[i]!.score).length;
  }
  return out.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
}
