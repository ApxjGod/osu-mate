/* obs-ws.ts: osu!mate's connection to OBS, over the WebSocket server that's in OBS (from 28 on). What it's used
 * for is in views/obs-control.ts. How it works: github.com/obsproject/obs-websocket, docs/generated/protocol.md */
import { Emitter } from "./emitter";

export type ObsLinkState =
  | { kind: "off" }
  | { kind: "connecting" }
  /** OBS's version, "" until it said it */
  | { kind: "on"; version: string }
  /** it wants one, or another one */
  | { kind: "password" }
  /** OBS isn't open, or its server is off */
  | { kind: "away" };

type Data = Record<string, unknown>;
export interface ObsEvent {
  type: string;
  data: Data;
}

/** The kinds of messages. */
const HELLO = 0, IDENTIFY = 1, IDENTIFIED = 2, EVENT = 5, REQUEST = 6, ANSWER = 7;
/** Of what osu!mate wants to know: scenes, and outputs such as the recording. */
export const EVENTS = (1 << 2) | (1 << 6);
/** how it closes after a wrong password */
const WRONG_PASSWORD = 4009;
/** ms until it's tried again, and how long a request can take */
const AGAIN = 5000;
const PATIENCE = 5000;

/** What's sent instead of the password. */
export async function authAnswer(password: string, salt: string, challenge: string): Promise<string> {
  const hash = async (text: string): Promise<string> => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))));
  return hash((await hash(password + salt)) + challenge);
}
export const identify = (authentication: string | null): { op: number; d: Data } =>
  ({ op: IDENTIFY, d: { rpcVersion: 1, eventSubscriptions: EVENTS, ...(authentication && { authentication }) } });

interface Waiting {
  done(answer: Data): void;
  failed(why: Error): void;
  timer: number;
}

export class ObsSocket {
  readonly bus = new Emitter<{ state: ObsLinkState; event: ObsEvent }>();
  state: ObsLinkState = { kind: "off" };
  private url: string | null = null;
  private socket: WebSocket | null = null;
  private timer = 0;
  private asked = 0;
  private readonly waiting = new Map<string, Waiting>();

  /** `password` is only asked for when OBS wants one. */
  constructor(private readonly password: () => Promise<string | null>) {}

  get on(): boolean {
    return this.state.kind === "on";
  }

  /** Connects to `url`, anew if it is already; null ends it. */
  use(url: string | null): void {
    clearTimeout(this.timer);
    this.url = url;
    this.drop();
    if (url) this.connect();
    else this.tell({ kind: "off" });
  }

  request<Answer = Data>(requestType: string, requestData: Data = {}): Promise<Answer> {
    const { socket } = this;
    if (!socket || !this.on) return Promise.reject(new Error("OBS isn't connected"));
    const requestId = `${++this.asked}`;
    return new Promise((done, failed) => {
      const timer = window.setTimeout(() => this.answered(requestId)?.failed(new Error("OBS didn't answer")), PATIENCE);
      this.waiting.set(requestId, { done: done as Waiting["done"], failed, timer });
      socket.send(JSON.stringify({ op: REQUEST, d: { requestType, requestId, requestData } }));
    });
  }
  private answered(id: string): Waiting | undefined {
    const one = this.waiting.get(id);
    clearTimeout(one?.timer);
    this.waiting.delete(id);
    return one;
  }

  private tell(state: ObsLinkState): void {
    if (JSON.stringify(state) === JSON.stringify(this.state)) return;
    this.state = state;
    this.bus.emit("state", state);
  }

  /** There's no connection from here on, and nothing that's asked gets an answer. */
  private drop(): void {
    const { socket } = this;
    this.socket = null;
    socket?.close();
    for (const id of [...this.waiting.keys()]) this.answered(id)?.failed(new Error("OBS isn't there any more"));
  }

  private connect(): void {
    if (!this.url) return;
    const again = (): void => {
      this.timer = window.setTimeout(() => this.connect(), AGAIN);
    };
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.tell({ kind: "away" });
      return again();
    }
    this.socket = socket;
    // while it isn't there it shouldn't say something else every few seconds
    if (this.state.kind !== "away" && this.state.kind !== "password") this.tell({ kind: "connecting" });
    socket.onmessage = ({ data }) => {
      let message: { op?: number; d?: Data };
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      void this.read(socket, message.op, message.d ?? {});
    };
    socket.onclose = ({ code }) => {
      if (this.socket !== socket) return;
      this.drop();
      // with the same password it wouldn't be any better
      if (code === WRONG_PASSWORD) return this.tell({ kind: "password" });
      this.tell({ kind: "away" });
      again();
    };
  }

  private async read(socket: WebSocket, kind: number | undefined, d: Data): Promise<void> {
    if (this.socket !== socket) return;
    if (kind === HELLO) return this.greet(socket, d.authentication as { salt: string; challenge: string } | undefined);
    if (kind === IDENTIFIED) {
      this.tell({ kind: "on", version: "" });
      const { obsVersion = "" } = await this.request<{ obsVersion?: string }>("GetVersion").catch(() => ({ obsVersion: "" }));
      if (this.socket === socket && this.on) this.tell({ kind: "on", version: obsVersion });
    } else if (kind === EVENT) this.bus.emit("event", { type: String(d.eventType ?? ""), data: (d.eventData ?? {}) as Data });
    else if (kind === ANSWER) {
      const { result, code = "?", comment } = (d.requestStatus ?? {}) as { result?: boolean; code?: number; comment?: string };
      const one = this.answered(String(d.requestId));
      if (result) one?.done((d.responseData ?? {}) as Data);
      else one?.failed(new Error(comment || `OBS said no (${code})`));
    }
  }

  private async greet(socket: WebSocket, wants?: { salt: string; challenge: string }): Promise<void> {
    let answer: string | null = null;
    if (wants) {
      const password = await this.password();
      if (this.socket !== socket) return;
      if (!password) {
        this.drop();
        return this.tell({ kind: "password" });
      }
      answer = await authAnswer(password, wants.salt, wants.challenge);
    }
    if (this.socket === socket) socket.send(JSON.stringify(identify(answer)));
  }
}
