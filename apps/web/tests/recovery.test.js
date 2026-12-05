import test from "node:test";
import assert from "node:assert/strict";
import {
  takeRecoveryToken,
  validRecoveryToken,
  recoveryPasswordError,
  subscribeRecoveryLinks,
} from "../src/features/auth/recovery.js";
test("Recovery URL fragment and query credentials are stripped without browser storage", () => {
  for (const ending of ["#token=", "?token="]) {
    let replaced;
    const browser = {
      location: {
        href:
          "https://frontend.example/reset-password" + ending + "a".repeat(64),
      },
      history: {
        state: null,
        replaceState: (_s, _t, url) => {
          replaced = url;
        },
      },
    };
    assert.equal(validRecoveryToken(takeRecoveryToken(browser)), true);
    assert.equal(replaced, "/reset-password");
  }
});
test("Missing malformed or oversized reset credentials cannot be submitted", () => {
  for (const token of ["", "a".repeat(63), "a".repeat(65), "x".repeat(64)])
    assert.equal(validRecoveryToken(token), false);
});
test("Recovery shares existing password byte policy and confirmation checks", () => {
  assert.match(
    recoveryPasswordError("Strong!Password123", "Other!Password123"),
    /match/,
  );
  assert.match(recoveryPasswordError("weak", "weak"), /12/);
  assert.notEqual(
    recoveryPasswordError("é".repeat(36) + "Aa1!", "é".repeat(36) + "Aa1!"),
    "",
  );
  assert.equal(
    recoveryPasswordError("Strong!Password123", "Strong!Password123"),
    "",
  );
});
test("BUG010 same-document recovery link is consumed once across popstate/hashchange and cleanup removes listeners", () => {
  const listeners = {},
    received = [];
  const browser = {
    location: { href: "https://frontend.example/reset-password" },
    history: {
      state: null,
      replaceState: (_s, _t, path) => {
        browser.location.href = "https://frontend.example" + path;
      },
    },
    addEventListener: (name, fn) => {
      listeners[name] = fn;
    },
    removeEventListener: (name) => {
      delete listeners[name];
    },
  };
  const cleanup = subscribeRecoveryLinks(browser, (t) => received.push(t));
  browser.location.href += "#token=" + "b".repeat(64);
  listeners.popstate();
  listeners.hashchange();
  assert.equal(received.length, 1);
  assert.equal(validRecoveryToken(received[0]), true);
  assert.equal(
    browser.location.href,
    "https://frontend.example/reset-password",
  );
  cleanup();
  assert.deepEqual(listeners, {});
});
