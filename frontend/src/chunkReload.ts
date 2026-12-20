/**
 * Pages load as separate chunks, and a redeploy deletes the old ones, so an open tab may reload once per build
 * (`key`) to get the current one. Not while offline, where a reload only shows the browser's offline page, and not
 * when storage is blocked, where nothing would stop a loop. The page's own "didn't load" message covers both.
 */
export function mayReloadForNewBuild(key: string): boolean {
  if (!navigator.onLine) return false;
  try {
    if (sessionStorage.getItem(key)) return false;
    sessionStorage.setItem(key, "1");
    return true;
  } catch { return false; } // Storage can be blocked (private mode, policies).
}
