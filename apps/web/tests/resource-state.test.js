import test from "node:test";
import assert from "node:assert/strict";
import { resourceState, failedResource } from "../src/lib/resource-state.js";
const cached = {
  path: "/orders?page=1",
  scope: "user1",
  revision: 0,
  data: { orders: [1] },
};
test("background refresh retains data only for the identical URL and authorization scope", () => {
  assert.equal(
    resourceState(cached, cached.path, 1, "user1").data,
    cached.data,
  );
  assert.equal(resourceState(cached, cached.path, 1, "user1").loading, true);
  for (const [path, scope] of [
    ["/orders?page=2", "user1"],
    [cached.path, "user2"],
  ])
    assert.deepEqual(resourceState(cached, path, 1, scope), { loading: true });
  assert.deepEqual(resourceState(cached, null, 1, "user1"), { loading: false });
});
test("failed refresh displays cached data as stale without presenting failures as empty success", () => {
  const error = new Error("offline");
  const state = failedResource(
    cached,
    { path: cached.path, scope: cached.scope, revision: 1 },
    error,
  );
  assert.equal(state.error, error);
  assert.equal(state.data, cached.data);
  assert.equal(
    resourceState(state, cached.path, 1, cached.scope).loading,
    false,
  );
  assert.equal(
    failedResource(
      cached,
      { path: cached.path, scope: "other", revision: 1 },
      error,
    ).data,
    undefined,
  );
});

test("authorization and missing-record failures discard previously loaded data", () => {
  for (const status of [401, 403, 404]) {
    const error = Object.assign(new Error("Access unavailable"), { status });
    assert.equal(
      failedResource(
        cached,
        { path: cached.path, scope: cached.scope, revision: 1 },
        error,
      ).data,
      undefined,
    );
  }
});

test("directory filtering retains visible rows only inside the same authorization scope", () => {
  const old = {
    path: "/users?page=1",
    scope: "1:ADMIN:users.read",
    data: { users: [{ id: 1 }] },
    revision: 0,
  };
  const updating = resourceState(old, "/users?search=Leila", 0, old.scope, {
    keepPreviousData: true,
  });
  assert.equal(updating.data, old.data);
  assert.equal(updating.loading, true);
  assert.equal(updating.refreshing, true);
  assert.equal(
    resourceState(old, "/users?role=EMPLOYEE", 0, "1:HR:users.read", {
      keepPreviousData: true,
    }).data,
    undefined,
  );
  assert.equal(
    resourceState(old, "/stations", 0, old.scope, { keepPreviousData: true })
      .data,
    undefined,
  );
});
