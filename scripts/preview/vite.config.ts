/* The app in a normal browser, with a made-up library: `npm run dev:browser`, then http://localhost:1431.
 *
 *   ?sets=5000            a library that big
 *   preview.osu = "…"     in the console, how things around the app are (backend/kept.ts)
 *   node scripts/preview/tosu.mjs, obs.mjs    stand-ins for tosu and OBS
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { click, cover, song } from "./song";

const here = dirname(fileURLToPath(import.meta.url));
const BASE = "/__osumate/";

/** Also for trying things in the console: `await part("src/player.ts")` is that module as the app has it. */
const START = `window.__OSUMATE_BASE__ = "${BASE}";
performance.setResourceTimingBufferSize(5000);
window.part = (path) => import(performance.getEntriesByType("resource").map(({ name }) => name).filter((name) => new URL(name).pathname === "/" + path).at(-1));`;

/** The files the app gets from its own address otherwise: osumate://localhost/. */
function files(): Plugin {
  const made = new Map<string, { type: string; body: Buffer }>();
  const make = (name: string): { type: string; body: Buffer } | null => {
    const [, seed, bpm, seconds] = /^file\/song-(\d+)-(\d+)-(\d+)$/.exec(name)?.map(Number) ?? [];
    if (seconds) return { type: "audio/wav", body: song(seed, bpm, seconds) };
    const art = /^(?:file|thumb\/\d+)\/cover-(\d+)$/.exec(name);
    if (art) return { type: "image/svg+xml", body: Buffer.from(cover(Number(art[1]))) };
    return /^skin\/.+\.wav$/.test(name) ? { type: "audio/wav", body: click(name.includes("clap")) } : null;
  };
  return {
    name: "osu-mate-files",
    transformIndexHtml: (html) => html.replace("<head>", `<head><script>${START}</script>`),
    configureServer({ middlewares }) {
      middlewares.use((request, response, next) => {
        if (!request.url?.startsWith(BASE)) return next();
        const name = decodeURIComponent(request.url.slice(BASE.length));
        const file = made.get(name) ?? make(name);
        if (!file) return void response.writeHead(404).end();
        made.set(name, file);
        // a few songs are enough
        if (made.size > 60) made.delete(made.keys().next().value!);
        const { type, body } = file;
        const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "") ?? [];
        const start = Number(from ?? 0);
        const end = to ? Math.min(Number(to), body.length - 1) : body.length - 1;
        const part = from ? { "Content-Range": `bytes ${start}-${end}/${body.length}` } : {};
        response.writeHead(from ? 206 : 200, { "Content-Type": type, "Content-Length": end - start + 1, "Accept-Ranges": "bytes", "Cache-Control": "max-age=3600", ...part });
        response.end(body.subarray(start, end + 1));
      });
    },
  };
}

const backend = (name: string): string => join(here, "backend", `${name}.ts`);

export default defineConfig({
  root: resolve(here, "../.."),
  clearScreen: false,
  server: { port: 1431, strictPort: true },
  resolve: {
    alias: {
      "@tauri-apps/api/core": backend("core"),
      "@tauri-apps/api/event": backend("events"),
      ...Object.fromEntries(["api/window", "api/app", "plugin-dialog", "plugin-opener", "plugin-updater"].map((part) => [`@tauri-apps/${part}`, backend("app")])),
    },
  },
  plugins: [files()],
});
