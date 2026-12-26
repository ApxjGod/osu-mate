/* app.ts: the small parts of Tauri in the preview: the window, dialogs, links and updates. */
import { sleep, ways } from "./kept";

export const getVersion = async (): Promise<string> => "0.0.0-preview";
export const openUrl = async (url: string): Promise<void> => void window.open(url, "_blank", "noopener");
export const open = async (): Promise<string | null> => prompt("Which folder?");
export const save = async ({ defaultPath = "file" }: { defaultPath?: string } = {}): Promise<string> => `C:/Preview/${defaultPath}`;
/** A browser's window, which can't be moved by the page. */
export const getCurrentWindow = (): { onMoved: () => Promise<void> } => ({ onMoved: async () => {} });

type Progress = { event: "Started"; data: { contentLength: number } } | { event: "Progress"; data: { chunkLength: number } } | { event: "Finished" };

/** An update if one's asked for (kept.ts); it comes down, but can't be installed. */
export async function check(): Promise<unknown> {
  await sleep(500);
  if (!ways.update) return null;
  const [size, parts] = [12_000_000, 20];
  return {
    version: ways.update,
    body: "An update for the preview",
    async downloadAndInstall(tell: (progress: Progress) => void = () => {}) {
      tell({ event: "Started", data: { contentLength: size } });
      for (let i = 0; i < parts; i++) {
        await sleep(150);
        tell({ event: "Progress", data: { chunkLength: size / parts } });
      }
      tell({ event: "Finished" });
      throw new Error("The preview can't be updated.");
    },
  };
}
