/* mix.ts — one skin put together from several: the circles of one, the cursor of another, the
 * sounds of a third, everything else from the first. The same list of files draws the playfield
 * and goes into the .osk. */
export type Files = [name: string, hash: string][];
export type Part = "circles" | "cursor" | "sounds";
export const PARTS: readonly Part[] = ["circles", "cursor", "sounds"];

const stem = (name: string): string => name.replace(/\\/g, "/").toLowerCase().replace(/(@2x)?\.[a-z0-9]+$/, "");
const CIRCLES = /^(hitcircle|hitcircleoverlay|hitcircleselect|approachcircle|reversearrow|default-\d|slider(startcircle|endcircle|b|scorepoint|followcircle).*|followpoint.*)/;

/** Which part a file belongs to; null: the rest of the skin. */
export function partOf(name: string): Part | null {
  if (/\.(wav|mp3|ogg)$/i.test(name)) return "sounds";
  const s = stem(name);
  if (/^cursor/.test(s)) return "cursor";
  return CIRCLES.test(s) ? "circles" : null;
}

const iniValue = (ini: string, key: string): string | null => new RegExp(`^[ \\t]*${key}[ \\t]*:[ \\t]*(.*?)[ \\t]*(?://.*)?$`, "im").exec(ini)?.[1] || null;

/** A line of skin.ini set (or put into its section, which is made when it's missing). */
export function setIni(ini: string, section: string, key: string, value: string): string {
  const line = new RegExp(`^[ \\t]*${key}[ \\t]*:.*$`, "im");
  if (line.test(ini)) return ini.replace(line, () => `${key}: ${value}`);
  const head = new RegExp(`^[ \\t]*\\[${section}\\].*$`, "im");
  return head.test(ini) ? ini.replace(head, (m) => `${m}\n${key}: ${value}`) : `${ini.trimEnd()}\n\n[${section}]\n${key}: ${value}\n`;
}

export interface Source {
  files: Files;
  ini: string;
}

/** The mix's files (without skin.ini) and its skin.ini. A part its skin has nothing for stays the base's. */
export function mix(base: Source, picks: Partial<Record<Part, Source>>, name: string): Source {
  let ini = setIni(base.ini, "General", "Name", name);
  let files = base.files.filter(([n]) => stem(n) !== "skin");
  for (const part of PARTS) {
    const from = picks[part];
    if (!from) continue;
    // the numbers may be called something of the skin's own
    const prefix = (part === "circles" && iniValue(from.ini, "HitCirclePrefix")?.replace(/\\/g, "/").toLowerCase()) || "default";
    const taken: Files = [];
    for (const [n, h] of from.files) {
      const digit = part === "circles" && prefix !== "default" && stem(n).startsWith(`${prefix}-`) ? /^\d$/.exec(stem(n).slice(prefix.length + 1))?.[0] : undefined;
      if (digit) taken.push([`default-${digit}${/@2x\.[a-z]+$/i.test(n) ? "@2x" : ""}${/\.[a-z]+$/i.exec(n)![0]}`, h]);
      else if (partOf(n) === part && !(prefix !== "default" && /^default-\d$/.test(stem(n)))) taken.push([n, h]);
    }
    if (!taken.length) continue;
    files = [...files.filter(([n]) => partOf(n) !== part), ...taken];
    if (part === "circles") {
      ini = setIni(ini, "Fonts", "HitCirclePrefix", "default");
      ini = setIni(ini, "Fonts", "HitCircleOverlap", iniValue(from.ini, "HitCircleOverlap") ?? "-2");
    }
    if (part === "cursor") for (const k of ["CursorExpand", "CursorRotate", "CursorCentre"]) ini = setIni(ini, "General", k, iniValue(from.ini, k) ?? "1");
  }
  return { files, ini };
}
