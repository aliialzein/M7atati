import { test } from "node:test";
import assert from "node:assert/strict";
import {
  beirutLocal,
  reportInstant,
  attendanceRangeError,
} from "../src/lib/attendance-report.js";
const now = new Date("2026-11-28T10:00:00Z");
test("shared historical validation describes analytics without changing its timezone semantics", () => {
  assert.match(
    attendanceRangeError("2030-01-01T00:00", "", now, "Analytics"),
    /^Analytics.*future/,
  );
});
test("converts Beirut inputs independently of host/browser timezone", () => {
  assert.equal(beirutLocal(now), "2026-11-28T12:00");
  assert.equal(reportInstant("2026-11-28T12:00"), "2026-11-28T10:00:00.000Z");
  assert.equal(reportInstant("2026-07-01T12:00"), "2026-07-01T09:00:00.000Z");
  assert.equal(reportInstant("2026-03-29T00:30"), null);
});
test("validates past/current and future explicit instants without changing shift rules", () => {
  assert.equal(
    attendanceRangeError("2026-11-27T23:00", "2026-11-28T01:00", now),
    "",
  );
  assert.equal(
    attendanceRangeError("2026-11-28T11:59", "2026-11-28T12:00", now),
    "",
  );
  assert.match(attendanceRangeError("2026-11-28T12:01", "", now), /future/);
  assert.match(attendanceRangeError("", "2026-11-29T00:00", now), /future/);
  assert.match(
    attendanceRangeError("2026-11-28T11:00", "2026-11-27T11:00", now),
    /after/,
  );
});
