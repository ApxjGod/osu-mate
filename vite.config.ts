import { defineConfig } from "vite";

/** osu!mate itself, the companion, what OBS shows, and the test of how fast Linux draws. */
const input = { main: "index.html", companion: "companion.html", obs: "obs.html", renderTest: "render-test.html" };

export default defineConfig({
  // src-tauri/tauri.conf.json looks for it there
  server: { port: 1430, strictPort: true, watch: { ignored: ["**/src-tauri/**", "**/sidecar/**"] } },
  build: { target: "es2022", rolldownOptions: { input } },
  envPrefix: ["TAURI_ENV_", "VITE_"],
  // cargo writes to the same terminal
  clearScreen: false,
});
