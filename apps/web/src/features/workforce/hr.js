import { reportInstant } from "../../lib/attendance-report.js";
export function workRangeError(from, to) {
  const a = reportInstant(from),
    b = reportInstant(to);
  return (from && !a) || (to && !b)
    ? "Select valid Asia/Beirut times. Nonexistent daylight-saving times cannot be selected."
    : a && b && a >= b
      ? "End must be after start."
      : "";
}
