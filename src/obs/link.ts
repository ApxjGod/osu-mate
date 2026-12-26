/* link.ts: how a page for OBS hears from osu!mate. The app's little server passes on what the window and Rust have
 * to say, in parts (lib/obs-parts.ts), each as an event of its own.
 *
 * `?osumate=<port>` is for a page that comes from Vite while developing, `?osumate=preview` for the preview in a
 * browser, where the window's stand-in talks over a channel instead. With `?edit=1` the page is inside the app,
 * being arranged (views/hud-editor.ts), and the app puts everything in by hand. */
import { Emitter } from "../lib/emitter";
import type { PartName, Parts } from "../lib/obs-parts";

export const options = new URLSearchParams(location.search);
export const arranging = options.get("edit") === "1";
const from = options.get("osumate") ?? "";
const inPreview = from === "preview";
const server = Number(from) ? `http://127.0.0.1:${Number(from)}` : location.origin;

/** What was heard last of each part. */
export const parts: Parts = { config: null, map: null, tries: null, player: null, session: null, cue: null, keymap: null, keys: null, heart: null };
export const heard = new Emitter<Parts>();

export function hear<Name extends PartName>(name: Name, said: Parts[Name]): void {
  parts[name] = said;
  heard.emit(name, said);
}

export function listen(): void {
  if (inPreview) {
    const channel = new BroadcastChannel("osumate-obs");
    channel.onmessage = ({ data }: MessageEvent<{ part?: string; value?: unknown }>) => {
      if (data.part && data.part in parts) hear(data.part as PartName, data.value as never);
    };
    channel.postMessage({ hello: true });
    return;
  }
  // it connects again by itself when the app was closed
  const events = new EventSource(`${server}/obs/events`);
  for (const name of Object.keys(parts) as PartName[]) events.addEventListener(name, ({ data }) => hear(name, JSON.parse(data as string)));
}

/** Inside the app its own files are there to use; OBS gets them from the server, which has only those it needs. */
const ownFiles = arranging || inPreview;
const inApp = (): string =>
  (window as { __OSUMATE_BASE__?: string }).__OSUMATE_BASE__ ?? (/Windows/.test(navigator.userAgent) ? "http://osumate.localhost/" : "osumate://localhost/");

/** A map's picture, at least that wide if it's that large. */
export function artUrl(key: string, width: number): string {
  const size = [320, 640].find((one) => width <= one) ?? 1280;
  return ownFiles ? `${inApp()}thumb/${size}/${key}` : `${server}/obs/art/${size}/${key}`;
}
export const audioUrl = (key: string): string => (ownFiles ? `${inApp()}file/${key}` : `${server}/obs/audio/${key}`);
