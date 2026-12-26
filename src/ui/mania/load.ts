/* load.ts: gets an osu!mania skin ready to draw. */
import type { LoadedSkin } from "../../lib/skin/skins";
import { ArgonSkin } from "./argon";
import { LegacySkin, skinsMania } from "./legacy";
import type { ManiaSkin } from "./skin";
import { TrianglesSkin } from "./triangles";

export async function loadManiaSkin(skin: LoadedSkin, keys: number): Promise<ManiaSkin> {
  const { kind } = skin.entry;
  if (kind === "argon" || kind === "argon-pro") return new ArgonSkin(keys, kind === "argon-pro");
  // osu!lazer's classic skin has everything for one that has nothing for osu!mania
  const complete = kind === "classic" || skin.chain.length > 1 || skinsMania(skin, keys);
  if (kind !== "triangles" && skin.own && complete) return LegacySkin.load(skin, keys);
  return new TrianglesSkin(keys);
}
