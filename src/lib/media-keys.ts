/* media-keys.ts: the keyboard's play and skip keys, and what the system shows about the song. */
import { player } from "../player";
import { thumbUrl } from "./api";
import { displayArtist, displayTitle } from "./format";
import { store } from "./store";

const KEYS: Partial<Record<MediaSessionAction, () => void>> = {
  play: () => player.toggle(),
  pause: () => player.toggle(),
  stop: () => player.stop(),
  nexttrack: () => player.next(),
  previoustrack: () => player.prev(),
};

/** What it says about the song that plays. */
function describe(): MediaMetadata | null {
  const { snap, prefs } = store;
  const { now } = player;
  if (!now || !snap) return null;
  const set = snap.sets[now.set];
  const artwork = now.bg ? [{ src: new URL(thumbUrl(now.bg, 360), location.href).href, sizes: "360x360", type: "image/jpeg" }] : [];
  return new MediaMetadata({ title: displayTitle(set, prefs.unicode), artist: displayArtist(set, prefs.unicode), album: snap.maps[now.map]?.version, artwork });
}

export function useMediaKeys(): void {
  const { mediaSession } = navigator;
  if (!mediaSession) return;
  for (const [key, act] of Object.entries(KEYS)) {
    try {
      mediaSession.setActionHandler(key as MediaSessionAction, act);
    } catch {
      // this system has no such key
    }
  }
  const show = (): void => {
    mediaSession.metadata = describe();
    mediaSession.playbackState = !player.now ? "none" : player.playing ? "playing" : "paused";
  };
  player.bus.on("track", show);
  player.bus.on("state", show);
}
