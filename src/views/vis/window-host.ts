/* window-host.ts: the visualizer in osu!mate's own window plays what the player plays. */
import { api, appUrl, fileUrl, mediaUrl, thumbUrl } from "../../lib/api";
import { loadChart } from "../../lib/charts";
import { analysers, outputLatency } from "../../lib/eq";
import { follow } from "../../lib/tosu-follow";
import { plainName } from "../../lib/vis/storyboard";
import { player } from "../../player";
import { visPrefs, type VisHost } from "./host";

export const windowHost: VisHost = {
  prefs: visPrefs,
  playing: () => player.playing,
  rate: () => player.rate,
  position: () => player.audio.currentTime,
  latency: outputLatency,
  analysers: () => {
    const found = analysers();
    return found && { rate: found.ctx.sampleRate, long: found.long, short: found.short };
  },
  play: (dt, now) => (follow.alongside ? follow.feel.frame(dt, now) : null),
  artUrl: thumbUrl,
  timing: async (map) => {
    const { beats, kiai } = await loadChart(map);
    return { beats, kiai };
  },
  video: async (map) => {
    const found = await api.mapVideo(map);
    return found && { url: mediaUrl(found.file) ?? fileUrl(found.file), offset: found.offset };
  },
  storyboard: async (map) => {
    const found = await api.mapStoryboard(map);
    if (!found) return null;
    const files = new Map(found.files.map(([name, path]) => [plainName(name), path]));
    return {
      osu: found.osu,
      osb: found.osb,
      url: (name) => {
        const path = files.get(name);
        return path === undefined ? null : appUrl(path);
      },
    };
  },
};
