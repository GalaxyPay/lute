import { onScopeDispose } from "vue";
import { refreshIfStale } from "./refresh";

/** Coming back to the page, or online, refreshes anything older than this. */
export const RETURN_AGE = 60_000;
/** While the page stays visible; matches how long prices are cached. */
export const VISIBLE_AGE = 3 * 60_000;
const TICK = 30_000;

/**
 * Keeps balances and prices current in a page left open: on returning to it,
 * on reconnecting, and every few minutes while it is visible.
 */
export function useAutoRefresh(enabled: () => boolean) {
  function check(maxAge: number) {
    if (enabled() && !document.hidden) void refreshIfStale(maxAge);
  }
  const onReturn = () => check(RETURN_AGE);
  // Restored from the back/forward cache, not a first load.
  const onPageShow = (e: PageTransitionEvent) => e.persisted && onReturn();

  document.addEventListener("visibilitychange", onReturn);
  // A window behind others counts as visible until fully covered, so coming
  // back to it may change only the focus.
  window.addEventListener("focus", onReturn);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("online", onReturn);
  // Ticks more often than it refreshes, so a failure is soon retried.
  const timer = window.setInterval(() => check(VISIBLE_AGE), TICK);

  onScopeDispose(() => {
    document.removeEventListener("visibilitychange", onReturn);
    window.removeEventListener("focus", onReturn);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("online", onReturn);
    window.clearInterval(timer);
  });
}
