/* heart.ts: the heart rate monitor. The connection is made in src-tauri/src/heart.rs; here's which one it is
 * and what it says. The pages for OBS hear it from there directly. */
import { listen } from "@tauri-apps/api/event";
import { api, isTauri } from "./api";
import { Emitter } from "./emitter";
import { setPrefs, store } from "./store";

export interface HeartDevice {
  id: string;
  name: string;
  /** how well it's heard, dBm */
  rssi: number | null;
}
export interface HeartReading {
  bpm: number;
  /** whether it's on the skin, if it knows */
  contact: boolean | null;
  /** ms between the beats since the last reading, if it says that */
  rr?: number[];
}
export interface HeartStatus {
  state: "off" | "connecting" | "on" | "lost";
  name: string | null;
  battery: number | null;
  message: string | null;
}

const NOBODY: HeartStatus = { state: "off", name: null, battery: null, message: null };
/** ms for which a reading is still true */
const TRUE_FOR = 6000;

class Heart {
  readonly bus = new Emitter<{ reading: HeartReading; status: HeartStatus }>();
  status = NOBODY;
  private heard: { reading: HeartReading; at: number } | null = null;
  private started = false;

  /** The pulse now, if it's known. */
  get bpm(): number | null {
    if (!this.heard || performance.now() - this.heard.at > TRUE_FOR) return null;
    const { bpm, contact } = this.heard.reading;
    return bpm > 0 && contact !== false ? bpm : null;
  }

  /** It's there, but nobody wears it. */
  get offSkin(): boolean {
    return this.heard?.reading.contact === false;
  }

  init(): void {
    if (this.started) return;
    this.started = true;
    void listen<HeartReading>("heart", ({ payload: reading }) => {
      this.heard = { reading, at: performance.now() };
      this.bus.emit("reading", reading);
    });
    void listen<HeartStatus>("heart-status", ({ payload }) => this.tell(payload));
    const { id, name } = store.prefs.heart ?? {};
    if (isTauri && id) api.heartConnect(id, name ?? "").catch(() => {});
  }
  private tell(status: HeartStatus): void {
    if (status.state !== "on") this.heard = null;
    this.status = status;
    this.bus.emit("status", status);
  }

  /** It's this one from now on, also the next time. */
  use({ id, name }: HeartDevice): Promise<void> {
    setPrefs({ heart: { id, name } });
    this.tell({ ...NOBODY, state: "connecting", name });
    return api.heartConnect(id, name);
  }
  forget(): Promise<void> {
    setPrefs({ heart: { id: null, name: null } });
    this.tell(NOBODY);
    return api.heartDisconnect();
  }
}

export const heart = new Heart();
