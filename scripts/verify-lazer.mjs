// Tries osu!mate's import with the osu!lazer that's installed (src-tauri/src/lazer_verify.rs) and puts its
// version on the list of those it works with, lazer-compat.json. With any other version osu!mate doesn't
// touch the library, so every update of lazer needs this once. Close lazer first.
//
//   npm run verify-lazer                try it, and put it on the list
//   npm run verify-lazer -- --check     only try it
//   npm run verify-lazer -- --push      also commit and push the list
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const wants = (option) => process.argv.includes(`--${option}`);

function run(program, args, env = {}) {
  const { status } = spawnSync(program, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
  if (status !== 0) process.exit(status ?? 1);
}

run("node", ["scripts/build-sidecar.mjs", "--if-missing"]);
run(
  "cargo",
  ["test", "--manifest-path", "src-tauri/Cargo.toml", "--lib", "lazer_verify::installed_lazer", "--", "--ignored", "--exact", "--nocapture"],
  { OSU_MATE_VERIFY_WRITE: wants("check") ? "0" : "1" },
);

if (wants("push")) {
  const { version } = JSON.parse(readFileSync(`${root}/lazer-compat.json`, "utf8")).tested[0];
  run("git", ["commit", "-m", `Works with lazer ${version.replace("-lazer", "")}`, "--", "lazer-compat.json"]);
  run("git", ["push"]);
}
