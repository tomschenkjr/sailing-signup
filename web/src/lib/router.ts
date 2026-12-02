import { useSyncExternalStore } from 'react';

// Hash routing keeps GitHub Pages happy (no server-side rewrites needed).
const subscribe = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};
const getPath = () => window.location.hash.replace(/^#/, '') || '/';

export function useRoute(): string[] {
  const path = useSyncExternalStore(subscribe, getPath);
  return path.split('/').filter(Boolean);
}

export function navigate(path: string) {
  window.location.hash = path;
}
