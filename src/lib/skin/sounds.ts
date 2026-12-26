/* sounds.ts: where a skin's hit sounds come from, as in osu!lazer (MIT, ppy Pty Ltd). */
import type { FileSource } from "./textures";

/** "soft-hitclap" without its bank */
const bare = (name: string): string => name.slice(name.indexOf("-") + 1);

/** What a drum's sound is for (see src-tauri/src/hitsounds.rs). */
const ROLE = { hit: "b", second: "s", flourish: "f" };

function first(sources: readonly FileSource[], names: readonly string[]): string | undefined {
  for (const source of sources) {
    for (const name of names) {
      const url = source.sound(name);
      if (url) return url;
    }
  }
  return undefined;
}

export class SoundChain {
  /** `legacy`: how many of them, from the first, are osu!stable's kind; `argon`: it has argon's own drums */
  constructor(readonly sources: readonly FileSource[], private readonly legacy = 0, private readonly argon = false) {}

  /** The sound's url: of "soft-hitclap", "catch:banana:3" or "taiko:b:soft-hitclap:strong". */
  find(name: string): string | undefined {
    const [ruleset, role, sound, bank] = name.split(":");
    if (ruleset === "taiko" && sound) return this.drum(role, sound, bank);
    if (ruleset === "catch" && role === "banana") return first(this.sources, ["metronomelow", "catch-banana"]);
    return first(this.sources, [name, bare(name)]);
  }

  /** `bank`: argon's, which goes by how loud it is. */
  private drum(role: string, sound: string, bank: string): string | undefined {
    if (this.argon) {
      if (role === ROLE.hit || role === ROLE.flourish) return first(this.sources, [`taiko-${bank}-${bare(sound)}`, `taiko-${bare(sound)}`]);
      // its strong hits have a flourish instead of a second sound
      if (role === ROLE.second) return undefined;
    }
    if (role === ROLE.flourish) return undefined;
    const old = this.sources.slice(0, this.legacy);
    return first(old, [`taiko-${sound}`, `taiko-${bare(sound)}`, bare(sound)]) ?? first(this.sources.slice(this.legacy), [sound, bare(sound)]);
  }
}
