/* around.ts: what's around the app in the preview: the pages for OBS, a heart rate monitor, the companion window,
 * Discord. */
import { emit } from "./events";
import { type Commands, kept, sleep } from "./kept";

const port = kept<number | null>("overlay", null);
const password = kept<string | null>("obs-password", null);

// The OBS pages are open in other tabs (/obs.html?view=…&osumate=preview). One that just came says hello.
const parts = new Map<string, unknown>();
const pages = new BroadcastChannel("osumate-obs");
const send = (part: string, value: unknown): void => {
  parts.set(part, value);
  pages.postMessage({ part, value });
};
pages.onmessage = ({ data }) => {
  if (data?.hello) for (const [part, value] of parts) pages.postMessage({ part, value });
};

/** A heart that gets faster and slower. */
let beating = 0;
async function wear(name: string | null): Promise<void> {
  const tell = (state: string, battery: number | null = null): void => void emit("heart-status", { state, name, battery, message: null });
  clearInterval(beating);
  if (!name) {
    tell("off");
    send("heart", null);
    return;
  }
  tell("connecting");
  await sleep(1000);
  tell("on", 64);
  const since = Date.now();
  beating = window.setInterval(() => {
    const reading = { bpm: Math.round(115 + 32 * Math.sin((Date.now() - since) / 12_000) + Math.random() * 4), contact: true };
    void emit("heart", reading);
    send("heart", { ...reading, at: Date.now() });
  }, 1000);
}

const nothing = (): null => null;

export const around: Commands = {
  overlay_port: () => port.get(),
  overlay_start() {
    port.set(24_180);
    return port.get();
  },
  overlay_stop: () => port.set(null),
  overlay_state: nothing,
  obs_part: ({ part, value }) => send(part, value),
  obs_password_get: () => password.get(),
  obs_password_set: ({ password: word }) => password.set(word || null),
  rename_clip: ({ path, name }) => path.replace(/[^/\\]+(?=\.\w+$)/, name),
  reveal_clip: ({ path }) => console.log("[preview] would show", path),

  heart_scan: async () => {
    await sleep(900);
    return [{ id: "00:11", name: "Pulse strap", rssi: -58 }, { id: "00:22", name: "Running watch", rssi: -81 }];
  },
  heart_connect: ({ name }) => wear(name),
  heart_disconnect: () => wear(null),

  open_companion: () => void window.open("/companion.html", "companion", "width=300,height=440"),
  ...Object.fromEntries(["close_companion", "fit_companion", "companion_moved", "place_companion", "companion_options", "show_main", "set_tray", "notify", "discord_set", "discord_post", "phone_page", "set_phone"].map((command) => [command, nothing])),
  discord_status: () => ({ configured: true, connected: false }),
  tosu_status: () => ({ running: false, path: null }),
  system_info: () => [],
};
