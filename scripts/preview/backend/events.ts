/* events.ts: @tauri-apps/api/event in the preview: a page tells itself, and the other windows (the companion) what's for them. */
export type UnlistenFn = () => void;

const events = new EventTarget();
const others = new BroadcastChannel("osumate-preview");
others.addEventListener("message", ({ data }) => void emit(data.name, data.payload));

export async function listen<T>(name: string, heard: (event: { payload: T }) => void): Promise<UnlistenFn> {
  const listener = (event: Event): void => heard({ payload: (event as CustomEvent<T>).detail });
  events.addEventListener(name, listener);
  return () => events.removeEventListener(name, listener);
}

export const emit = async (name: string, payload?: unknown): Promise<void> => void events.dispatchEvent(new CustomEvent(name, { detail: payload }));
export async function emitTo(_window: string, name: string, payload?: unknown): Promise<void> {
  others.postMessage({ name, payload });
}
