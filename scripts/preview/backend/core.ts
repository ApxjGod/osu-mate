/* core.ts: @tauri-apps/api/core in the preview: commands go to what's in this folder. */
import { around } from "./around";
import { lists } from "./collections";
import { type Args, type Commands, fail } from "./kept";
import { library } from "./library";
import { osu } from "./osu";

const commands: Commands = { ...library, ...lists, ...osu, ...around };

export async function invoke<T>(command: string, args: Args = {}): Promise<T> {
  const run = commands[command] ?? (() => fail("preview", `The preview can't do this (${command}).`));
  return (await run(args)) as T;
}
