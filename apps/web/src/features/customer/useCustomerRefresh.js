import { useEffect, useRef } from "react";
export function subscribeCustomerRefresh(latest, requested, poll) {
  const refresh = () => {
    if (
      document.visibilityState !== "visible" ||
      latest.current.loading ||
      requested.current
    )
      return;
    requested.current = true;
    latest.current.reload();
  };
  const timer = poll ? setInterval(refresh, 30000) : null;
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    if (timer) clearInterval(timer);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}
export function useCustomerRefresh(
  result,
  { enabled = true, poll = false } = {},
) {
  const latest = useRef(result),
    requested = useRef(false);
  latest.current = result;
  useEffect(() => {
    if (!result.loading) requested.current = false;
  }, [result.loading]);
  useEffect(() => {
    if (!enabled) return;
    return subscribeCustomerRefresh(latest, requested, poll);
  }, [enabled, poll]);
}
