/* discord.ts: shows in Discord what the player does (discord-activity.ts has the words): the map in osu!, or the
 * song in osu!mate. Looked at every second; src-tauri/src/discord.rs passes it on as often as Discord lets it. */
import { api, isTauri } from "./api";
import { type Activity, musicActivity, osuActivity } from "./discord-activity";
import { heart } from "./heart";
import { mapIndexOf } from "./history";
import { events, store } from "./store";
import { STATE, type TosuNow } from "./tosu";
import { follow } from "./tosu-follow";
import { tosu } from "./tosu-line";
import type { MapRow, SetRow } from "./types";
import { player } from "../player";

const EVERY = 1000;
/** ms a beginning has to be another before it's a new one; it's counted back from now, so it's never quite the same */
const ANOTHER = 2500;

class Presence {
  private timer = 0;
  private said: Activity | null | undefined;
  private readonly ids = new Map<string, string | null>();
  private began: { md5: string; at: number } | null = null;

  init(): void {
    if (!isTauri) return;
    const update = (): void => this.show(!!store.prefs.discord);
    update();
    events.on("prefs", (changed) => {
      if ("discord" in changed) update();
    });
  }
  private show(on: boolean): void {
    if (on === !!this.timer) return on ? undefined : this.say(null);
    if (!on) {
      window.clearInterval(this.timer);
      this.timer = 0;
      tosu.close(this);
      return this.say(null);
    }
    // also when osu! isn't followed otherwise
    tosu.open(this);
    const look = (): void => void this.look();
    this.timer = window.setInterval(look, EVERY);
    look();
  }

  private async look(): Promise<void> {
    // that one also knows when osu! was closed
    const now = follow.on ? follow.latest : tosu.now;
    const inOsu = now?.md5 && now.state !== STATE.menu ? now : null;
    if (inOsu?.state !== STATE.play) this.began = null;
    if (!inOsu) return this.say(this.music());
    const { map = null, set = null } = (await this.find(inOsu.md5)) ?? {};
    if (this.timer) this.say(osuActivity(inOsu, map, set, store.prefs.discordPulse ? heart.bpm : null, this.beginning(inOsu)));
  }

  private say(activity: Activity | null): void {
    if (JSON.stringify(activity) === JSON.stringify(this.said)) return;
    this.said = activity;
    api.discordSet(activity).catch(() => {});
  }

  private async find(md5: string): Promise<{ map: MapRow; set: SetRow } | null> {
    if (!this.ids.has(md5)) this.ids.set(md5, await api.mapByMd5(md5).catch(() => null));
    const { snap } = store;
    const map = snap?.maps[mapIndexOf(this.ids.get(md5) ?? undefined) ?? -1];
    return snap && map ? { map, set: snap.sets[map.set] } : null;
  }

  /** When the play began, unix ms, the same all through it. */
  private beginning({ state, md5, live, rate }: TosuNow): number | null {
    if (state !== STATE.play) return null;
    const at = Date.now() - Math.round(Math.max(0, live) / rate);
    if (this.began?.md5 !== md5 || Math.abs(this.began.at - at) > ANOTHER) this.began = { md5, at };
    return this.began.at;
  }

  private music(): Activity | null {
    const { snap, prefs } = store;
    const map = player.now && snap?.maps[player.now.map];
    if (!snap || !map || !player.playing || follow.alongside) return null;
    const { currentTime, duration } = player.audio;
    const song = musicActivity(map, snap.sets[map.set], currentTime, Number.isFinite(duration) ? duration : map.length / 1000, player.rate, prefs.unicode);
    const before = this.said?.details === song.details ? this.said.timestamps : undefined;
    const [was, is] = [before?.start, song.timestamps!.start];
    if (was !== undefined && Math.abs(was - is) < ANOTHER) {
      const { end } = song.timestamps!;
      song.timestamps = { start: was, ...(end !== undefined && { end: end + was - is }) };
    }
    return song;
  }
}

export const presence = new Presence();
