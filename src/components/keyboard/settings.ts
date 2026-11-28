// This device's keyboard settings (Settings › Keyboard): one localStorage key, since keyboards
// differ between machines. Every window of the app reads the same key and hears the others'
// changes (the `storage` event), so a switch flipped in one window holds in all of them.

import { useSyncExternalStore } from 'react';
import { DEFAULT_SETTINGS, STORAGE_KEY, keymapOf, parseSettings, serializeSettings, type KeyboardSettings, type Keymap } from '../../lib/keymap.pure';

let current: KeyboardSettings | null = null;
let currentMap: Keymap | null = null;
const listeners = new Set<() => void>();

function read(): KeyboardSettings {
  try {
    return parseSettings(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function getKeyboardSettings(): KeyboardSettings {
  if (!current) current = read();
  return current;
}

export function getKeymap(): Keymap {
  if (!currentMap) currentMap = keymapOf(getKeyboardSettings());
  return currentMap;
}

export function setKeyboardSettings(next: KeyboardSettings): void {
  current = next;
  currentMap = null;
  try {
    localStorage.setItem(STORAGE_KEY, serializeSettings(next));
  } catch {
    /* private mode: it holds until the window closes */
  }
  listeners.forEach((l) => l());
}

// Another window changed them: read again.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key !== STORAGE_KEY && e.key !== null) return;
    current = null;
    currentMap = null;
    listeners.forEach((l) => l());
  });
}

export function subscribeKeyboardSettings(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useKeyboardSettings(): KeyboardSettings {
  return useSyncExternalStore(subscribeKeyboardSettings, getKeyboardSettings, () => DEFAULT_SETTINGS);
}

/** A shortcut is being changed (Settings › Keyboard): its keys go to the recorder, not to leap. */
let recording = false;
export const setRecording = (on: boolean): void => {
  recording = on;
};
export const isRecording = (): boolean => recording;
