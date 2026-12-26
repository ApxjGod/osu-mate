/* tosu-line.ts: the connection to tosu (tosu.ts), one for everybody who wants to hear it. It's there as long as
 * someone does, and is tried again and again, as osu! and tosu come and go. */
import { api, isTauri } from "./api";
import { Emitter } from "./emitter";
import { t } from "./i18n";
import { readTosu, type TosuNow } from "./tosu";
import { toast } from "../ui/controls";

/** ms until it's tried again */
const AGAIN = 3000;
/** ms between two times osu!mate asks to be let in */
const ASK_AGAIN = 30_000;

/** Where tosu is. The preview in a browser can have its own instead (scripts/preview). */
export const TOSU_URL = ((): string => {
  try {
    const other = isTauri ? null : localStorage.getItem("osu-mate-preview-tosu");
    if (other) return other;
  } catch {
    // no storage, no other one
  }
  return "ws://127.0.0.1:24050/websocket/v2";
})();

class TosuLine {
  /** `gone`: also when it wasn't there to begin with */
  readonly bus = new Emitter<{ message: TosuNow; gone: null }>();
  /** what it said last; null without it */
  now: TosuNow | null = null;
  private readonly listeners = new Set<object>();
  private socket: WebSocket | null = null;
  private timer = 0;
  private asked = -Infinity;

  /** `who` wants to hear it from now on. */
  open(who: object): void {
    this.listeners.add(who);
    if (!this.socket && !this.timer) this.connect();
  }
  close(who: object): void {
    if (!this.listeners.delete(who) || this.listeners.size) return;
    clearTimeout(this.timer);
    this.timer = 0;
    const { socket } = this;
    this.socket = null;
    this.now = null;
    socket?.close();
  }

  private connect(): void {
    this.timer = 0;
    let heard = false;
    let socket: WebSocket;
    try {
      socket = new WebSocket(TOSU_URL);
    } catch {
      return this.later();
    }
    this.socket = socket;
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket) return;
      heard = true;
      let message: TosuNow | null = null;
      try {
        message = readTosu(JSON.parse(String(data)));
      } catch {
        // something else than JSON isn't for osu!mate
      }
      if (!message) return;
      this.now = message;
      this.bus.emit("message", message);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.now = null;
      if (!heard) this.askIn();
      this.bus.emit("gone", null);
      if (this.listeners.size) this.later();
    };
  }
  private later(): void {
    this.timer = window.setTimeout(() => this.connect(), AGAIN);
  }

  /** tosu only talks to the addresses on its list. If it's here but says nothing, osu!mate isn't on it yet. */
  private askIn(): void {
    const now = Date.now();
    if (!isTauri || now - this.asked < ASK_AGAIN) return;
    this.asked = now;
    api.tosuLetIn().then(({ changed, restarted }) => {
      if (!changed && !restarted) return;
      toast(restarted
        ? t("osu!mate put itself on tosu's allowed addresses and started tosu again, so osu!'s data comes through now.")
        : t("osu!mate put itself on tosu's allowed addresses, so osu!'s data comes through."), { kind: "success", timeout: 6000 });
    }).catch((error: unknown) => console.warn("[tosu] asking to be let in:", error));
  }
}

export const tosu = new TosuLine();
