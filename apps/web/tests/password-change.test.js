import test from "node:test";
import assert from "node:assert/strict";
import { passwordChangeError } from "../src/features/auth/password-change.js";
import { api, restoreSession, clearLocalSession } from "../src/api/client.js";
test("Profile validates current password, exact reuse, password policy and confirmation", () => {
  assert.match(passwordChangeError({}), /current/);
  assert.match(
    passwordChangeError({
      currentPassword: "Strong!Password123",
      newPassword: "Strong!Password123",
      confirmPassword: "Strong!Password123",
    }),
    /different/,
  );
  assert.match(
    passwordChangeError({
      currentPassword: "Old!Password123",
      newPassword: "weak",
    }),
    /12/,
  );
  assert.match(
    passwordChangeError({
      currentPassword: "Old!Password123",
      newPassword: "Strong!Password123",
      confirmPassword: "Other!Password123",
    }),
    /match/,
  );
  assert.equal(
    passwordChangeError({
      currentPassword: "Old!Password123",
      newPassword: "Strong!Password123",
      confirmPassword: "Strong!Password123",
    }),
    "",
  );
});
test("A late initial session response cannot restore a password-revoked session", async (t) => {
  globalThis.window = new EventTarget();
  t.after(() => delete globalThis.window);
  let finish;
  t.mock.method(
    globalThis,
    "fetch",
    () =>
      new Promise((r) => {
        finish = r;
      }),
  );
  const restoring = restoreSession();
  clearLocalSession();
  finish(Response.json({ user: { id: 42, role: "CUSTOMER" } }));
  assert.equal(await restoring, null);
});
test("A late refresh cannot emit authenticated state after password-change invalidation", async (t) => {
  const events = [];
  globalThis.window = new EventTarget();
  window.addEventListener("smartstation-session", (e) => events.push(e.detail));
  t.after(() => delete globalThis.window);
  let resolveMe, entered;
  t.mock.method(globalThis, "fetch", async (path) =>
    path === "/api/auth/me"
      ? new Promise((r) => {
          resolveMe = r;
          entered?.();
        })
      : Response.json({ message: "Unauthenticated" }, { status: 401 }),
  );
  const waiting = new Promise((r) => {
      entered = r;
    }),
    pending = api("/profile-slow");
  await waiting;
  clearLocalSession();
  resolveMe(Response.json({ user: { id: 42, role: "CUSTOMER" } }));
  await assert.rejects(pending, { status: 401 });
  assert.equal(
    events.some((v) => v?.id === 42),
    false,
  );
});
test("A pre-change request cannot sign out a newly adopted login when its stale refresh finishes", async (t) => {
  const events = [];
  globalThis.window = new EventTarget();
  window.addEventListener("smartstation-session", (e) => events.push(e.detail));
  t.after(() => delete globalThis.window);
  let resolveMe, entered;
  t.mock.method(globalThis, "fetch", async (path) =>
    path === "/api/auth/me"
      ? new Promise((r) => {
          resolveMe = r;
          entered?.();
        })
      : Response.json({ message: "Unauthenticated" }, { status: 401 }),
  );
  const waiting = new Promise((r) => {
      entered = r;
    }),
    pending = api("/old-session-request");
  await waiting;
  clearLocalSession();
  window.dispatchEvent(
    new CustomEvent("smartstation-session", {
      detail: { id: 77, role: "CUSTOMER" },
    }),
  );
  resolveMe(Response.json({ user: { id: 42, role: "CUSTOMER" } }));
  await assert.rejects(pending, { status: 401 });
  assert.equal(events.at(-1).id, 77);
});
