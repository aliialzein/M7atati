// Never pass exceptions, URLs, request bodies or provider objects to the console.
export function reportDiagnostic(
  event,
  { status, requestId } = {},
  enabled = import.meta.env?.DEV,
) {
  if (!enabled) return;
  const allowed = new Set(["api.request.failed", "ui.render.failed"]);
  if (!allowed.has(event)) return;
  const details = { event };
  if (Number.isInteger(status)) details.status = status;
  if (typeof requestId === "string" && /^[0-9a-f-]{36}$/i.test(requestId))
    details.requestId = requestId;
  console.error("M7atati diagnostic", details);
}
