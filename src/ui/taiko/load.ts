/* load.ts: gets an osu!taiko skin ready to draw. */
import { builtinSkinUrl } from "../../lib/api";
import type { LoadedSkin } from "../../lib/skin/skins";
import { FileSource, preload } from "../../lib/skin/textures";
import type { SkinList } from "../../lib/types";
import { ArgonSkin } from "./argon";
import { LegacySkin } from "./legacy";
import type { TaikoSkin } from "./skin";
import { TrianglesSkin } from "./triangles";

export async function loadTaikoSkin(skin: LoadedSkin, { triangles }: SkinList): Promise<TaikoSkin> {
  const { kind } = skin.entry;
  if (kind === "argon" || kind === "argon-pro") return new ArgonSkin(kind === "argon-pro");
  if (kind !== "triangles" && skin.chain.length) return LegacySkin.load(skin);
  const files = new FileSource(triangles.map((name): [string, string] => [name, builtinSkinUrl("triangles", name)]), null);
  const picture = (name: string) => files.texture(`taiko-drum-${name}`);
  const drum = { outer: picture("outer"), outerHit: picture("outer-hit"), inner: picture("inner"), innerHit: picture("inner-hit") };
  await preload(Object.values(drum));
  return new TrianglesSkin(drum);
}
