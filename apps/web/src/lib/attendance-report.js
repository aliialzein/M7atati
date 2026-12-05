const clock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Beirut",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
export const beirutLocal = (date = new Date()) =>
  clock.format(date).replace(" ", "T").slice(0, 16);
// Resolve the wall-clock input in Beirut, independently of the browser timezone.
// Try the offsets on either side of a transition; nonexistent DST times are invalid.
export function reportInstant(value, { rejectAmbiguous = false } = {}) {
  if (
    !value ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ||
    !validCalendarDate(value.slice(0, 10))
  )
    return null;
  const wall = Date.parse(value + ":00Z");
  if (!Number.isFinite(wall)) return null;
  const candidates = [-36, 0, 36]
    .map((hours) => {
      const sample = wall + hours * 3600000;
      const local = Date.parse(
        clock.format(new Date(sample)).replace(" ", "T") + "Z",
      );
      return wall - (local - sample);
    })
    .filter((instant) => beirutLocal(new Date(instant)) === value);
  if (rejectAmbiguous && new Set(candidates).size !== 1) return null;
  return candidates.length
    ? new Date(Math.min(...candidates)).toISOString()
    : null;
}
export function attendanceRangeError(
  from,
  to,
  now = new Date(),
  label = "Attendance",
) {
  const a = reportInstant(from),
    b = reportInstant(to);
  if ((from && !a) || (to && !b))
    return "Select a valid Asia/Beirut date and time.";
  if (
    (a && Date.parse(a) > now.getTime()) ||
    (b && Date.parse(b) > now.getTime())
  )
    return `${label} report dates and times cannot be in the future (Asia/Beirut).`;
  return a && b && a >= b ? "The end date must be after the start date." : "";
}

export const beirutToday = (now = new Date()) => beirutLocal(now).slice(0, 10);
export function validCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000"))
    return false;
  const date = new Date(value + "T00:00:00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
export function historicalRangeError(from, to, now = new Date()) {
  if ((from && !validCalendarDate(from)) || (to && !validCalendarDate(to)))
    return "Please enter a valid date.";
  const today = beirutToday(now);
  if (from && from > today) return "Start date cannot be in the future.";
  if (to && to > today) return "End date cannot be in the future.";
  if (from && to && from > to)
    return "End date cannot be earlier than start date.";
  return "";
}
