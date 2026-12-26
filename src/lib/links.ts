/* links.ts: finds maps in pasted text. A set or a difficulty can be written as a web link in
 * several ways, as an osu:// link, or as a bare set number; osu!Collector links name a whole
 * collection. What's downloaded in the end is decided by src-tauri/src/downloads.rs. */

export interface LinkTarget {
  kind: "set" | "beatmap";
  id: number;
}

export interface PastedLinks {
  /** links to maps, the first of each kind and id */
  links: string[];
  /** lines without any link */
  unknown: string[];
}

const LARGEST_ID = 2 ** 32 - 1;

/** the first folder of a link's path says what the number after it is */
const FOLDERS = new Map<string, LinkTarget["kind"]>([
  ["beatmapsets", "set"], ["s", "set"], ["dl", "set"],
  ["beatmaps", "beatmap"], ["b", "beatmap"],
]);

function toId(text: string | null | undefined): number | null {
  if (!text || !/^\d+$/.test(text)) return null;
  const id = Number(text);
  return id >= 1 && id <= LARGEST_ID ? id : null;
}

/** A link's address, without what chats like to put around it. */
function address(text: string): URL | null {
  const bare = text.trim().replace(/^[<"]+|[>"]+$/g, "");
  // osu://b/75 has "b" where a web link has its site: read as if it were on osu!'s
  const web = bare.replace(/^osu:\/\/?/i, "https://osu.ppy.sh/");
  return /^https?:\/\//i.test(web) && URL.canParse(web) ? new URL(web) : null;
}

const site = (url: URL): string => url.hostname.replace(/^(www\.)+/, "");

const folders = (url: URL): string[] => url.pathname.toLowerCase().split("/").filter(Boolean);

export function parseLink(text: string): LinkTarget | null {
  const number = toId(text.trim());
  if (number) return { kind: "set", id: number };
  const url = address(text);
  if (!url || site(url) !== "osu.ppy.sh") return null;
  const path = folders(url);
  // the oldest form: /p/beatmap?b=75
  const old = path.join("/") === "p/beatmap";
  const kind = old ? "beatmap" : FOLDERS.get(path[0]);
  const id = toId(old ? url.searchParams.get("b") : path[1]);
  return kind && id ? { kind, id } : null;
}

function collectorId(text: string): number | null {
  const url = address(text);
  if (!url || site(url) !== "osucollector.com") return null;
  const [folder, id] = folders(url);
  return folder === "collections" ? toId(id) : null;
}

const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);

/** The osu!Collector collections linked in a text. */
export const readCollectorIds = (text: string): number[] => [...new Set(words(text).map(collectorId).filter((id) => id !== null))];

/** The maps linked in a text, in between any other words. */
export function readLinks(text: string): PastedLinks {
  const links = new Map<string, string>();
  const unknown: string[] = [];
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    let any = false;
    for (const word of words(line)) {
      const target = parseLink(word);
      if (target) {
        const name = target.kind + target.id;
        links.set(name, links.get(name) ?? word);
      }
      any ||= !!target || collectorId(word) !== null;
    }
    if (!any) unknown.push(line);
  }
  return { links: [...links.values()], unknown };
}
