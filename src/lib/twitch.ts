/* twitch.ts — song requests out of a Twitch chat: osu!mate reads the channel's chat without a login
 * (Twitch lets anyone read along as "justinfan…"), picks the osu! links out, asks osu! what they are
 * and keeps the ones within the limits. It never writes in the chat. */
import { api, asApiError } from "./api";
import { Emitter } from "./emitter";
import { keep, kept, type RequestedMap } from "./kept";
import { store } from "./store";
import { toast } from "../ui/controls";
import { t } from "./i18n";
import { askedFor, channelOf, readLine, within } from "./twitch-chat";

const URL = "wss://irc-ws.chat.twitch.tv:443";
/** waiting at most: all together, and of one viewer */
const MOST = 60;
const EACH = 3;

export type ChatState = "off" | "connecting" | "on" | "lost";
export const twitchEvents = new Emitter<{ state: ChatState }>();

let ws: WebSocket | null = null;
let state: ChatState = "off";
let channel = "";
let retry = 0;
let tries = 0;
/** links waiting to be looked up, one a second */
let waiting: { from: string; id: number }[] = [];
let looking = false;

export const chatState = (): ChatState => state;
const set = (s: ChatState): void => {
  if (s === state) return;
  state = s;
  twitchEvents.emit("state", s);
};

function close(): void {
  clearTimeout(retry);
  const old = ws;
  ws = null;
  old?.close();
}

/** Listens or stops, as the settings say. */
export function syncTwitch(): void {
  const p = store.prefs.twitch;
  const want = p?.on && store.settings?.online ? channelOf(p.channel) ?? "" : "";
  if (want === channel) return;
  close();
  channel = want;
  waiting = [];
  tries = 0;
  if (want) open();
  else set("off");
}

function open(): void {
  set("connecting");
  let s: WebSocket;
  try {
    s = new WebSocket(URL);
  } catch {
    return again();
  }
  ws = s;
  s.onopen = () => {
    s.send(`NICK justinfan${10_000 + Math.floor(Math.random() * 80_000)}`);
    s.send(`JOIN #${channel}`);
  };
  s.onmessage = (e) => {
    if (ws !== s || typeof e.data !== "string") return;
    for (const line of e.data.split("\r\n")) {
      if (line.startsWith("PING")) s.send(line.replace("PING", "PONG"));
      // 366: the end of the channel's names, so we're in
      else if (/^:\S+ 366 /.test(line)) {
        tries = 0;
        set("on");
      } else if (/^(?:@\S+ )?:\S+ RECONNECT/.test(line)) s.close();
      else {
        const said = readLine(line);
        const id = said && askedFor(said.text);
        if (said && id) ask(said.from, id);
      }
    }
  };
  s.onclose = () => ws === s && again();
}

function again(): void {
  ws = null;
  set("lost");
  clearTimeout(retry);
  retry = window.setTimeout(open, Math.min(60_000, 2000 * 2 ** tries++));
}

function ask(from: string, id: number): void {
  const list = kept("requests");
  const same = (x: { from: string }) => x.from === from;
  if (list.length + waiting.length >= MOST || list.some((r) => r.beatmap === id) || waiting.some((w) => w.id === id)) return;
  if (list.filter(same).length + waiting.filter(same).length >= EACH) return;
  waiting.push({ from, id });
  if (!looking) void look();
}

async function look(): Promise<void> {
  looking = true;
  while (waiting.length) {
    const w = waiting[0];
    try {
      const m = await infoOf(w.id);
      const p = store.prefs.twitch;
      if (p?.on && channel && within(p, m) && !kept("requests").some((r) => r.beatmap === w.id)) {
        const r: RequestedMap = { ...m, from: w.from, added: Date.now() };
        keep("requests", [...kept("requests"), r]);
        toast(t("{name} asks for {title}", { name: w.from, title: `${m.title} [${m.version}]` }), { timeout: 5000 });
      }
    } catch (e) {
      console.warn("[twitch] request", w.id, asApiError(e).message);
    }
    waiting.shift();
    if (waiting.length) await new Promise((r) => setTimeout(r, 1000));
  }
  looking = false;
}

async function infoOf(id: number): Promise<Omit<RequestedMap, "from" | "added">> {
  const snap = store.snap;
  const m = snap?.maps.find((x) => x.onlineId === id);
  if (m) {
    const s = snap!.sets[m.set];
    return { set: s.onlineId, beatmap: id, map: m.id, title: s.title, artist: s.artist, version: m.version, sr: m.sr, mode: m.mode, length: m.length };
  }
  const o = await api.osuBeatmap(id);
  return { set: o.setId, beatmap: id, title: o.title, artist: o.artist, version: o.version, sr: o.sr, mode: o.mode, length: o.length };
}
