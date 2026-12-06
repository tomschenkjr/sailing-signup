import { useSyncExternalStore } from 'react';

// Hash routing keeps GitHub Pages happy (no server-side rewrites needed).
const subscribe = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};
const getPath = () => window.location.hash.replace(/^#/, '') || '/';

/** The path segments of the hash route; a trailing `?query` is not part of them. */
export function parseRoute(path: string): string[] {
  return path.split('?')[0].split('/').filter(Boolean);
}

export function useRoute(): string[] {
  const path = useSyncExternalStore(subscribe, getPath);
  return parseRoute(path);
}

/** The query of the hash route, e.g. `from=setup` in `#/faq?from=setup`. */
export function parseHashQuery(path: string): URLSearchParams {
  const i = path.indexOf('?');
  return new URLSearchParams(i < 0 ? '' : path.slice(i + 1));
}

export function useHashQuery(): URLSearchParams {
  const path = useSyncExternalStore(subscribe, getPath);
  return parseHashQuery(path);
}

export function navigate(path: string) {
  window.location.hash = path;
}
