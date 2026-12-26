/* events.ts: @tauri-apps/api/event in the preview: one page that tells itself. */
export type UnlistenFn = () => void;

const events = new EventTarget();

export async function listen<T>(name: string, heard: (event: { payload: T }) => void): Promise<UnlistenFn> {
  const listener = (event: Event): void => heard({ payload: (event as CustomEvent<T>).detail });
  events.addEventListener(name, listener);
  return () => events.removeEventListener(name, listener);
}

export const emit = async (name: string, payload?: unknown): Promise<void> => void events.dispatchEvent(new CustomEvent(name, { detail: payload }));
export const emitTo = (_window: string, name: string, payload?: unknown): Promise<void> => emit(name, payload);
