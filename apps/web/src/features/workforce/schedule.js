import { reportInstant, beirutLocal } from "../../lib/attendance-report.js";
import { moveDate } from "../employee/employee.js";
export const scheduleInstant = (value) =>
  reportInstant(value, { rejectAmbiguous: true });
export function scheduleError(start, end, now = new Date()) {
  const a = scheduleInstant(start),
    b = scheduleInstant(end);
  if (!a || !b)
    return "Enter valid, unambiguous Asia/Beirut dates and times. Daylight-saving gaps and repeated times cannot be selected.";
  if (a >= b) return "End must be after start.";
  return new Date(a) <= now ? "Only future shifts may be scheduled." : "";
}
export function touchesDay(shift, day) {
  return (
    beirutLocal(new Date(shift.startsAt)) < moveDate(day, 1) + "T00:00" &&
    beirutLocal(new Date(shift.endsAt)) > day + "T00:00"
  );
}
