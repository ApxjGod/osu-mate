/* load.ts: gets an osu!catch skin ready to draw. */
import { builtinSkinUrl } from "../../lib/api";
import type { LoadedSkin } from "../../lib/skin/skins";
import { FileSource } from "../../lib/skin/textures";
import type { SkinList } from "../../lib/types";
import { ArgonSkin } from "./argon";
import { LegacySkin } from "./legacy";
import type { CatchSkin } from "./skin";
import { loadCatcher, TrianglesSkin } from "./triangles";

export async function loadCatchSkin(skin: LoadedSkin, { triangles }: SkinList): Promise<CatchSkin> {
  const { kind } = skin.entry;
  if (kind === "argon" || kind === "argon-pro") return new ArgonSkin();
  const files = new FileSource(triangles.map((name): [string, string] => [name, builtinSkinUrl("triangles", name)]), null);
  const pictures = await loadCatcher((name) => files.texture(name));
  return kind === "triangles" || !skin.chain.length ? new TrianglesSkin(pictures) : LegacySkin.load(skin, pictures);
}
