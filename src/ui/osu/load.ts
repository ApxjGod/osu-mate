/* load.ts: gets an osu! skin ready to draw. */
import { builtinSkinUrl } from "../../lib/api";
import type { LoadedSkin } from "../../lib/skin/skins";
import { FileSource } from "../../lib/skin/textures";
import type { ChartData, SkinList } from "../../lib/types";
import { ArgonSkin } from "./argon";
import { OsuChart } from "./chart";
import { loadPictures } from "./defaults";
import { LegacySkin } from "./legacy";
import type { OsuSkin } from "./skin";
import { TrianglesSkin } from "./triangles";

export async function loadOsuSkin(skin: LoadedSkin, { triangles }: SkinList, data: ChartData): Promise<OsuSkin> {
  const { kind } = skin.entry;
  const files = new FileSource(triangles.map((name): [string, string] => [name, builtinSkinUrl("triangles", name)]), null);
  const pictures = await loadPictures((name) => files.texture(name));
  if (kind === "argon" || kind === "argon-pro") return new ArgonSkin(pictures, kind === "argon-pro");
  if (kind === "triangles" || !skin.chain.length) return new TrianglesSkin(pictures);
  return LegacySkin.load(skin, new OsuChart(data), pictures);
}
