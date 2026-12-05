import { useEffect, useRef } from "react";
export function subscribeCustomerRefresh(
  latest,
  requested,
  poll,
  intervalMs = 30000,
) {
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
  const timer = poll ? setInterval(refresh, intervalMs) : null;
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
  { enabled = true, poll = false, intervalMs = 30000 } = {},
) {
  const latest = useRef(result),
    requested = useRef(false);
  latest.current = result;
  useEffect(() => {
    if (!result.loading) requested.current = false;
  }, [result.loading]);
  useEffect(() => {
    if (!enabled) return;
    return subscribeCustomerRefresh(latest, requested, poll, intervalMs);
  }, [enabled, poll, intervalMs]);
}
