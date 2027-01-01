import { lazy, type ComponentType } from "react";

// Each page's code is its own file, fetched when it's first needed, so the
// fetch can fail: a dropped connection, or a deploy replacing the files while
// a tab from the old one is still open. Retrying in place doesn't help,
// because the browser remembers a failed module for the rest of the visit
// (Chrome doesn't even make a new request). A reload does: it starts over with
// the current build's files. It happens at most once per 10 s, and not while
// the browser reports being offline, so a file that is really missing shows
// PageErrorBoundary's message instead of reloading forever.
const RELOADED_AT_KEY = "skillforge:chunk-reload-at";
const RELOAD_GUARD_MS = 10_000;

export function lazyPage<T extends ComponentType<object>>(
  load: () => Promise<{ default: T }>,
  reload: () => void = () => window.location.reload(),
) {
  return lazy(() =>
    load().catch((error: unknown) => {
      if (reloadOnce(reload)) return new Promise<never>(() => {}); // the page is going away
      throw error;
    }),
  );
}

function reloadOnce(reload: () => void): boolean {
  if (!navigator.onLine) return false;
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT_KEY) ?? 0);
    if (Date.now() - last < RELOAD_GUARD_MS) return false;
    sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()));
  } catch {
    return false; // no storage means no loop protection, so don't reload
  }
  reload();
  return true;
}
