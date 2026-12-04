// Publish a GitHub release. GitHub Actions builds and signs the installer from the pushed tag.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const run = (args) => execFileSync("git", args, { cwd: root, stdio: "inherit" });
const out = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const fail = (message) => { console.error(`✗ ${message}`); process.exit(1); };
const which = process.argv[2];
if (!which) fail("Choose a version: npm run release -- patch, minor, or x.y.z");
if (out(["status", "--porcelain"])) fail("Commit or stash your changes before publishing.");
if (out(["branch", "--show-current"]) !== "main") fail("Publish from main.");
run(["fetch", "-q", "origin"]);
if (out(["rev-parse", "HEAD"]) !== out(["rev-parse", "origin/main"])) fail("Push main before publishing.");

const confPath = join(root, "src-tauri", "tauri.conf.json");
const conf = JSON.parse(readFileSync(confPath, "utf8"));
const [major, minor, patch] = conf.version.split(".").map(Number);
const version = which === "patch" ? `${major}.${minor}.${patch + 1}` : which === "minor" ? `${major}.${minor + 1}.0` : which;
if (!/^\d+\.\d+\.\d+$/.test(version) || version.localeCompare(conf.version, undefined, { numeric: true }) <= 0) fail(`${version} is not a newer version than ${conf.version}.`);
const changelogPath = join(root, "src", "lib", "changelog.json");
const changelog = JSON.parse(readFileSync(changelogPath, "utf8"));
if (!changelog.some((entry) => entry.version === version)) fail(`Add ${version} to src/lib/changelog.json first.`);
if (out(["tag", "--list", `v${version}`])) fail(`v${version} already exists.`);

const writeJson = (relative, update) => {
  const file = join(root, relative);
  const json = JSON.parse(readFileSync(file, "utf8"));
  update(json);
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
};
writeJson("package.json", (json) => { json.version = version; });
writeJson("package-lock.json", (json) => {
  json.version = version;
  if (json.packages?.[""]) json.packages[""].version = version;
});
const cargoPath = join(root, "src-tauri", "Cargo.toml");
writeFileSync(cargoPath, readFileSync(cargoPath, "utf8").replace(/^version = "[^"]+"/m, `version = "${version}"`));
const cargoLockPath = join(root, "src-tauri", "Cargo.lock");
writeFileSync(cargoLockPath, readFileSync(cargoLockPath, "utf8").replace(/(\[\[package\]\]\r?\nname = "osu-mate"\r?\nversion = ")[^"]+("\r?\n)/, `$1${version}$2`));
conf.version = version;
writeFileSync(confPath, `${JSON.stringify(conf, null, 2)}\n`);
run(["add", "package.json", "package-lock.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/tauri.conf.json"]);
run(["commit", "-m", `Release osu!mate ${version}`]);
run(["tag", "-a", `v${version}`, "-m", `osu!mate ${version}`]);
run(["push", "origin", "main", `v${version}`]);
console.log(`✓ Pushed v${version}. GitHub Actions will build, sign, and publish the Windows installer and updater metadata.`);
