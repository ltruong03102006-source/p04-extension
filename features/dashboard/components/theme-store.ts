import { useSyncExternalStore } from 'react';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'fdc.ui.theme';
const listeners = new Set<() => void>();

const readInitialTheme = (): ThemeMode => {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (stored === 'dark' || stored === 'light') {
      return stored;
    }
  } catch {
    return 'light';
  }
  const prefersDark =
    globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  return prefersDark ? 'dark' : 'light';
};

let currentTheme: ThemeMode = readInitialTheme();

const applyTheme = (theme: ThemeMode): void => {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
  }
};

applyTheme(currentTheme);

export const toggleTheme = (): void => {
  currentTheme = currentTheme === 'light' ? 'dark' : 'light';
  applyTheme(currentTheme);
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, currentTheme);
  } catch {
    void currentTheme;
  }
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useTheme = (): ThemeMode =>
  useSyncExternalStore(
    subscribe,
    () => currentTheme,
    () => 'light',
  );
