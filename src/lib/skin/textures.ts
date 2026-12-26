/* textures.ts: finds a skin's pictures and sounds by the names osu! has for them, the way osu!lazer does
 * (MIT, ppy Pty Ltd), and loads the pictures. */
import type { SkinIni } from "./ini";
import { LATEST_VERSION } from "./ini";

export interface TexRef {
  url: string;
  /** 2 if it's twice as large as it's shown */
  ratio: number;
}

export interface Anim {
  frames: TexRef[];
  /** ms each of them is shown */
  frameLength: number;
  loop: boolean;
}

const PICTURES = ["", ".png", ".jpg"];
const SOUNDS = ["", ".wav", ".mp3", ".ogg"];
const LARGE = "@2x";
const USUAL_FRAME = 1000 / 60;

const spelled = (name: string): string => name.replaceAll("\\", "/").toLowerCase();

/** One skin's files. */
export class FileSource {
  private readonly urls: ReadonlyMap<string, string>;

  /** `ini`: null if it has none; `madeFor`: its version, whatever that says */
  constructor(files: Iterable<readonly [name: string, url: string]>, readonly ini: SkinIni | null, private readonly madeFor?: number) {
    this.urls = new Map(Array.from(files, ([name, url]) => [spelled(name), url]));
  }

  get version(): number {
    return this.madeFor ?? this.ini?.version ?? LATEST_VERSION;
  }

  private find(name: string, endings: readonly string[]): string | undefined {
    const key = spelled(name);
    const ending = endings.find((end) => this.urls.has(key + end));
    return ending === undefined ? undefined : this.urls.get(key + ending);
  }

  sound(name: string): string | undefined {
    return this.find(name, SOUNDS);
  }

  /** The large one if there is one. */
  texture(name: string): TexRef | null {
    const plain = name.replaceAll(LARGE, "");
    const [, stem, ending] = /^(.*?)(\.[^./\\]+)?\.?$/s.exec(plain)!;
    const large = this.find(stem + LARGE + (ending ?? ""), PICTURES);
    if (large) return { url: large, ratio: 2 };
    const url = this.find(plain, PICTURES);
    return url ? { url, ratio: 1 } : null;
  }

  /** ms for each picture of the animations that go by this setting */
  get configuredFrame(): number | null {
    const rate = Number.parseInt(this.ini?.config.get("AnimationFramerate") ?? "", 10);
    return rate > 0 ? 1000 / rate : null;
  }
}

export interface AnimationTiming {
  /** the skin says how fast it is; without that it takes a second in all */
  applyConfigFrameRate?: boolean;
  frameLength?: number;
}

/** Skins that stand in for each other: what the first one doesn't have comes from the next. */
export class TextureChain {
  constructor(readonly sources: readonly FileSource[]) {}

  texture(name: string): TexRef | null {
    for (const source of this.sources) {
      const found = source.texture(name);
      if (found) return found;
    }
    return null;
  }

  /** All pictures of an animation (name-0, name-1 and so on) come from the same skin. A single one, without a
   * number, does too if there are none, or always if it's not `animated`. */
  animation(name: string, animated: boolean, loop: boolean, { applyConfigFrameRate = false, frameLength }: AnimationTiming = {}): Anim | null {
    for (const source of this.sources) {
      const frames: TexRef[] = [];
      for (let next = animated && source.texture(`${name}-0`); next; next = source.texture(`${name}-${frames.length}`)) frames.push(next);
      if (frames.length) {
        const configured = applyConfigFrameRate ? (source.configuredFrame ?? 1000 / frames.length) : USUAL_FRAME;
        return { frames, frameLength: frameLength ?? configured, loop };
      }
      const single = source.texture(name);
      if (single) return { frames: [single], frameLength: USUAL_FRAME, loop };
    }
    return null;
  }
}

/** What an animation shows this long after it began. */
export function frameAt({ frames, frameLength, loop }: Anim, ms: number): TexRef {
  if (frames.length === 1 || !(ms > 0)) return frames[0];
  const passed = Math.floor(ms / frameLength);
  return frames[loop ? passed % frames.length : Math.min(passed, frames.length - 1)];
}

// ── the pictures themselves ──────────────────────────────────────────────────

const loading = new Map<string, Promise<void>>();
const loaded = new Map<string, HTMLImageElement>();

function load(url: string): Promise<void> {
  let job = loading.get(url);
  if (!job) {
    const picture = Object.assign(new Image(), { crossOrigin: "anonymous", decoding: "async" });
    job = new Promise((done) => {
      picture.onload = () => {
        loaded.set(url, picture);
        done();
      };
      // one that can't be read is one the skin doesn't have
      picture.onerror = () => done();
    });
    picture.src = url;
    loading.set(url, job);
  }
  return job;
}

export async function preload(wanted: readonly (TexRef | Anim | null | undefined)[]): Promise<void> {
  const refs = wanted.flatMap((ref) => (ref ? ("frames" in ref ? ref.frames : [ref]) : []));
  await Promise.all(refs.map(({ url }) => load(url)));
}

/** A picture that's loaded, and how large it's shown. */
export function tex(ref: TexRef | null | undefined): { img: HTMLImageElement; w: number; h: number } | null {
  const img = ref && loaded.get(ref.url);
  return img?.naturalWidth ? { img, w: img.naturalWidth / ref!.ratio, h: img.naturalHeight / ref!.ratio } : null;
}
