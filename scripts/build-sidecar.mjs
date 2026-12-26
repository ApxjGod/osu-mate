/* build-sidecar.mjs: builds the two .NET programs that osu!mate talks to lazer with, and puts them where Tauri looks.
 *
 * The reader is a program of its own. The importer runs inside lazer's own .NET, so only its .dll and a starter are
 * needed (src-tauri/src/lazer_import.rs).
 *
 *   --if-missing        only what isn't there, or is older than its sources
 *   --target <triple>   for another computer than this one, by Rust's name for it */
import { execFileSync } from "node:child_process";
import { cpSync, globSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

/** What .NET calls the computers that osu!mate is made for. */
const RUNTIMES = {
  "x86_64-unknown-linux-gnu": "linux-x64",
  "x86_64-pc-windows-msvc": "win-x64",
  "x86_64-apple-darwin": "osx-x64",
  "aarch64-apple-darwin": "osx-arm64",
};

const { values: wish } = parseArgs({ options: { "if-missing": { type: "boolean" }, target: { type: "string" } } });
const thisComputer = () => /^host: (.+)$/m.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))?.[1].trim();
const triple = wish.target ?? thisComputer();
const runtime = RUNTIMES[triple];
if (!runtime) throw new Error(`osu!mate isn't made for ${triple}`);

const home = join(import.meta.dirname, "..");
const binaries = join(home, "src-tauri", "binaries");
const exe = runtime.startsWith("win") ? ".exe" : "";

const changed = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** `files` are what's taken from where it was built, and where each goes. */
function build(name, project, how, from, files) {
  const folder = join(home, "sidecar", project);
  const sources = globSync("*.{cs,csproj,xml}", { cwd: folder }).map((file) => changed(join(folder, file)));
  const there = Math.min(...Object.values(files).map(changed));
  if (wish["if-missing"] && there >= Math.max(...sources)) return console.log(`${name} is up to date`);
  console.log(`Building ${name} for ${triple}`);
  execFileSync("dotnet", [...how, folder, "--configuration", "Release", "--runtime", runtime, "--nologo"], { stdio: "inherit" });
  for (const [file, to] of Object.entries(files)) cpSync(join(home, "sidecar", from, file), to);
}

const published = join(home, "sidecar", "out");
build("the reader", "LazerReader", ["publish", "--output", published], "out", {
  [`osu-mate-reader${exe}`]: join(binaries, `osu-mate-reader-${triple}${exe}`),
});

const importer = ["osu-mate-import.dll", `osu-mate-import${exe}`];
build("the importer", "LazerImport", ["build", "--verbosity", "quiet"], join("LazerImport", "bin", "Release", "net8.0", runtime), {
  ...Object.fromEntries(importer.map((file) => [file, join(binaries, "osu-mate-import", file)])),
});
