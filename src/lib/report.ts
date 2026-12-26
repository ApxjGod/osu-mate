/* report.ts: what this computer is, for the reports on how fast osu!mate runs. In English: they're sent to the maker. */
import { getVersion } from "@tauri-apps/api/app";
import { api } from "./api";

/** What the graphics card is called, if it may be known. */
export function gpuName(): string | null {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    if (!gl) return null;
    const exact = gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL;
    return (exact && gl.getParameter(exact)) || gl.getParameter(gl.RENDERER) || null;
  } catch {
    return null;
  }
}

/** Each as "name: value". */
export async function systemLines(): Promise<string[]> {
  const [version, system] = await Promise.all([getVersion().catch(() => "?"), api.systemInfo().catch((): [string, string][] => [])]);
  const all: [string, string | null][] = [
    ["osu!mate", version], ...system, ["GPU (WebGL)", gpuName()],
    ["Screen", `${screen.width}×${screen.height} at ${devicePixelRatio}x · window ${innerWidth}×${innerHeight}`],
  ];
  return all.filter(([, value]) => value).map(([name, value]) => `${name}: ${value}`);
}
