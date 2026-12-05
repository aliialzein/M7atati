import test from "node:test";
import assert from "node:assert/strict";
import {
  historicalRangeError,
  beirutToday,
  reportInstant,
} from "../src/lib/attendance-report.js";
const now = new Date("2026-11-28T22:30:00Z");
test("historical calendar validation accepts today, equal dates and optional dates", () => {
  for (const [a, b] of [
    ["", ""],
    ["2024-02-29", "2024-02-29"],
    ["2026-11-20", "2026-11-29"],
    ["2026-11-29", "2026-11-29"],
    ["2026-11-29", ""],
    ["", "2026-11-29"],
  ])
    assert.equal(historicalRangeError(a, b, now), "");
  for (const d of ["2026-02-30", "2025-02-29", "11/20/2026"])
    assert.match(historicalRangeError(d, "", now), /valid/);
  assert.match(
    historicalRangeError("2026-11-29", "2026-11-28", now),
    /earlier/,
  );
  assert.match(historicalRangeError("2026-11-30", "", now), /Start.*future/);
  assert.match(historicalRangeError("", "2026-11-30", now), /End.*future/);
  assert.match(historicalRangeError("2026-11-30", "2026-12-01", now), /future/);
  assert.equal(beirutToday(now), "2026-11-29");
});
test("Beirut wall times reject impossible dates/DST gaps and preserve repeated times", () => {
  for (const d of [
    "2026-02-30T12:00",
    "2025-02-29T12:00",
    "2026-03-29T00:30",
    "",
  ])
    assert.equal(reportInstant(d), null);
  assert.equal(reportInstant("2026-10-24T23:30"), "2026-10-24T20:30:00.000Z");
});
