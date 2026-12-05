import test from "node:test";
import assert from "node:assert/strict";
import { reportDiagnostic } from "../src/lib/diagnostics.js";
test("browser diagnostics allowlist fields and remain disabled in production", () => {
  const previous = console.error,
    rows = [];
  console.error = (...args) => rows.push(args);
  try {
    reportDiagnostic(
      "api.request.failed",
      { status: 503, requestId: "secret", password: "secret", body: "secret" },
      true,
    );
    reportDiagnostic("ui.render.failed", {}, false);
    reportDiagnostic("untrusted-event", {}, true);
    assert.deepEqual(rows, [
      ["M7atati diagnostic", { event: "api.request.failed", status: 503 }],
    ]);
  } finally {
    console.error = previous;
  }
});
