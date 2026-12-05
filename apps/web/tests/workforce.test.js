import test from "node:test";
import assert from "node:assert/strict";
import {
  scheduleInstant,
  scheduleError,
  touchesDay,
} from "../src/features/workforce/schedule.js";
test("Beirut scheduling rejects DST gaps and repeated times", () => {
  assert.equal(scheduleInstant("2027-03-28T00:30"), null);
  assert.equal(scheduleInstant("2027-10-30T23:30"), null);
  assert.equal(scheduleInstant("2027-06-01T08:00"), "2027-06-01T05:00:00.000Z");
});
test("future overnight shifts are valid; reversed or started work is refused", () => {
  const now = new Date("2026-12-01T00:00Z");
  assert.equal(scheduleError("2026-12-06T22:00", "2026-12-07T06:00", now), "");
  assert.match(
    scheduleError("2026-12-07T06:00", "2026-12-06T22:00", now),
    /End/,
  );
  assert.match(
    scheduleError("2026-11-30T12:00", "2026-12-01T12:00", now),
    /future/,
  );
});
test("calendar displays overnight and cross-week shifts using half-open days", () => {
  const s = { startsAt: "2026-12-06T20:00Z", endsAt: "2026-12-07T04:00Z" };
  assert(touchesDay(s, "2026-12-06"));
  assert(touchesDay(s, "2026-12-07"));
  assert(!touchesDay(s, "2026-12-08"));
  assert(
    !touchesDay(
      { startsAt: "2026-12-06T19:00Z", endsAt: "2026-12-06T22:00Z" },
      "2026-12-07",
    ),
  );
});
