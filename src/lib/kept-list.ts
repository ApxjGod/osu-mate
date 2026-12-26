/* kept-list.ts: a list that Rust keeps, such as the pools or the matches. After every change it's read again, so
 * what's here is always what's there. */
import { asApiError } from "./api";
import { Emitter, events } from "./store";
import { toast } from "../ui/controls";

export class KeptList<One extends { id: string }> {
  readonly bus = new Emitter<{ changed: One[] }>();
  all: One[] = [];
  loaded = false;
  private started = false;

  constructor(private readonly name: string, private readonly read: () => Promise<One[]>) {}

  byId(id: string): One | undefined {
    return this.all.find((one) => one.id === id);
  }

  /** From now on, and again with every new library: what's in the list can be about its maps. */
  init(): void {
    if (this.started) return;
    this.started = true;
    void this.load();
    events.on("library", () => void this.load());
  }
  async load(): Promise<void> {
    try {
      const all = await this.read();
      this.loaded = true;
      this.set(all);
    } catch (error) {
      console.warn(`[${this.name}]`, asApiError(error).message);
    }
  }
  set(all: One[]): void {
    this.all = all;
    this.bus.emit("changed", all);
  }

  /** Changes something. If it doesn't work it's said, after `failed`, and there's no result. */
  async change<Result>(doing: () => Promise<Result>, failed: string): Promise<Result | undefined> {
    try {
      return await this.after(doing);
    } catch (error) {
      toast(`${failed} ${asApiError(error).message}`, { kind: "danger" });
      return undefined;
    }
  }
  /** The same, but whoever asked says why it didn't work. */
  async after<Result>(doing: () => Promise<Result>): Promise<Result> {
    try {
      return await doing();
    } finally {
      await this.load();
    }
  }
}
