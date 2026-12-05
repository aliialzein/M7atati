// Optional visual QA using an existing Chrome CDP endpoint. All /api requests are
// fulfilled with synthetic fixtures; this script never writes application data.
import fs from "node:fs/promises";
import assert from "node:assert/strict";
const phase = process.argv.includes("--before") ? "before" : "after";
const consoleErrors = [];
const output = `outputs/ui-ux/${phase}`;
await fs.mkdir(output, { recursive: true });
const target = await (
  await fetch("http://127.0.0.1:9333/json/new?about:blank", { method: "PUT" })
).json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) =>
  socket.addEventListener("open", resolve, { once: true }),
);
let seq = 0;
const pending = new Map(),
  unknown = new Set(),
  errors = [];
let role = "ADMIN",
  empty = false,
  failed = false,
  authenticated = true,
  createSuccess = false,
  restricted = false,
  claimSuccess = false,
  completeSuccess = false;
let mutationCalls = 0;
const apiCalls = [];
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
const permissions = [
  "stations.read",
  "stations.create",
  "stations.update",
  "users.read",
  "users.create",
  "users.update",
  "employees.transfer",
  "attendance.read",
  "attendance.self.write",
  "shifts.read",
  "shifts.manage",
  "orders.read",
  "orders.create",
  "orders.update",
  "orders.cancel",
  "payments.manage",
  "reports.read",
  "pricing.read",
  "pricing.update",
];
const station = {
  id: 1,
  name: "Beirut Training Station",
  address: "Synthetic demonstration branch",
  isActive: true,
  managerId: 2,
};
const employee = {
  id: 3,
  name: "Training Employee",
  email: "employee@example.test",
  role: "EMPLOYEE",
  stationId: 1,
  isActive: true,
  updatedAt: "2026-12-01T09:00:00Z",
};
const order = {
  id: 101,
  stationId: 1,
  station,
  pump: { id: 1, number: 1 },
  fuelType: { id: 1, name: "Gasoline 95", code: "gasoline_95" },
  fulfillmentType: "IN_STATION",
  status: "PENDING",
  paymentStatus: "PAID",
  orderedVolume: "20",
  orderedAmountMinor: 2500,
  currency: "USD",
  unitPriceMinor: 125,
  createdAt: "2026-12-01T09:00:00Z",
  claimedAt: null,
  completedAt: null,
  assignedEmployeeId: null,
  payments: [],
  events: [],
  canAssign: true,
};
function fixture(url, method) {
  const path = url.pathname.replace(/^\/api/, "");
  const pagination = {
    page: 1,
    limit: 20,
    total: empty ? 0 : 1,
    totalPages: empty ? 0 : 1,
  };
  const rows = (v) => (empty ? [] : v);
  if (path === "/auth/me")
    return {
      user: {
        id: role === "ADMIN" ? 1 : role === "MANAGER" ? 2 : 3,
        name: `Training ${role.toLowerCase()}`,
        email: "training@example.test",
        role,
        stationId: role === "ADMIN" || role === "HR" ? null : 1,
        permissions: restricted ? [] : permissions,
      },
    };
  if (path === "/auth/logout") return {};
  if (
    path === "/employee/orders/101/claim" &&
    method === "POST" &&
    claimSuccess
  ) {
    Object.assign(order, {
      status: "IN_PROGRESS",
      assignedEmployeeId: 3,
      claimedAt: "2026-12-03T08:00:00Z",
    });
    return { order };
  }
  if (
    path === "/employee/orders/101/complete" &&
    method === "POST" &&
    completeSuccess
  ) {
    Object.assign(order, {
      status: "COMPLETED",
      completedAt: "2026-12-03T09:00:00Z",
    });
    return { order };
  }
  if (path === "/users" && method === "POST" && createSuccess)
    return { user: { ...employee, id: 4 } };
  if (method !== "GET") return null;
  if (path === "/auth/recovery-status") return { available: true };
  if (path === "/payments/availability")
    return {
      card: {
        available: false,
        provider: "STRIPE",
        reason: "Sandbox is unavailable in this fixture",
      },
      cash: { available: true },
    };
  if (path === "/fuel-types")
    return {
      fuelTypes: [
        { id: 1, name: "Gasoline 95", code: "gasoline_95" },
        { id: 2, name: "Diesel", code: "diesel" },
      ],
    };
  if (
    path === "/stations" ||
    path === "/stations/picker" ||
    path === "/stations/managed"
  )
    return { stations: rows([station]), pagination };
  if (path === "/stations/1") return { station };
  if (path.endsWith("/pumps"))
    return {
      pumps: rows([{ id: 1, number: 1, status: "IDLE", available: true }]),
    };
  if (path === "/users")
    return {
      users: rows(
        url.searchParams.get("role") === "MANAGER"
          ? [{ ...employee, id: 2, name: "Training Manager", role: "MANAGER" }]
          : [employee],
      ),
      pagination,
    };
  if (path === "/users/3") return { user: employee };
  if (path === "/employee/attendance/current")
    return {
      state: "CHECKED_OUT",
      openRecord: null,
      assignedStation: station,
      canCheckIn: true,
      canCheckOut: false,
    };
  if (path.endsWith("/analytics"))
    return {
      stationId: 1,
      attendance: {
        totalRecords: empty ? 0 : 1,
        openRecords: 0,
        closedRecords: empty ? 0 : 1,
      },
      orders: {
        totalOrders: empty ? 0 : 1,
        countsByStatus: { PENDING: empty ? 0 : 1, COMPLETED: 0 },
      },
    };
  if (path === "/employee/shifts" || path === "/shifts")
    return {
      shifts: rows([
        {
          id: 1,
          employeeId: 3,
          stationId: 1,
          employee,
          station,
          startsAt: "2026-12-04T07:00:00Z",
          endsAt: "2026-12-04T15:00:00Z",
        },
      ]),
      pagination,
    };
  if (path === "/attendance" || path.endsWith("/attendance"))
    return {
      attendance: rows([
        {
          id: 1,
          employeeId: 3,
          stationId: 1,
          employee,
          station,
          clockInAt: "2026-12-01T07:00:00Z",
          clockOutAt: "2026-12-01T15:00:00Z",
          createdAt: "2026-12-01T07:00:00Z",
        },
      ]),
      pagination,
    };
  if (path.endsWith("/order-employees"))
    return { employees: [{ ...employee, eligible: true }] };
  if (path.endsWith("/events")) return { events: [] };
  if (path === "/employee/orders")
    return {
      orders: rows(order.status === "PENDING" ? [order] : []),
      pagination,
      stationId: 1,
    };
  if (path === "/employee/orders/mine")
    return {
      orders: rows(order.status === "IN_PROGRESS" ? [order] : []),
      pagination,
      stationId: 1,
    };
  if (path === "/orders/mine" || path.endsWith("/orders"))
    return {
      orders: rows([order]),
      pagination,
      stationId: 1,
      dataSource: "database",
    };
  if (/\/orders\/101$/.test(path))
    return { order, stationId: 1, dataSource: "database" };
  if (path === "/fuel-prices/selling")
    return {
      prices: rows([
        {
          id: 1,
          fuelTypeId: 1,
          unitPrice: "1.25",
          currency: "USD",
          effectiveAt: "2026-12-01T07:00:00Z",
        },
      ]),
      pagination,
    };
  if (path.startsWith("/fuel-prices"))
    return {
      prices: rows([
        {
          id: 1,
          fuelCode: "gasoline_95",
          price: "1.25",
          currency: "USD",
          unit: "litre",
          effectiveAt: "2026-12-01",
          stale: false,
          freshness: "Current",
        },
      ]),
      pagination,
    };
  unknown.add(path);
  return null;
}
socket.addEventListener("message", async (event) => {
  const message = JSON.parse(event.data);
  if (message.id) {
    const item = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) item.reject(Error(message.error.message));
    else item.resolve(message.result);
    return;
  }
  if (
    message.method === "Runtime.consoleAPICalled" &&
    message.params.type === "error"
  ) {
    const text = message.params.args
      .map((argument) => argument.value ?? argument.description ?? "")
      .join(" ");
    if (!text.includes("M7atati diagnostic"))
      consoleErrors.push(text.slice(0, 300));
  }
  if (message.method === "Runtime.exceptionThrown")
    errors.push({
      text: message.params.exceptionDetails.text,
      description: message.params.exceptionDetails.exception?.description,
    });
  if (message.method === "Fetch.requestPaused") {
    const { requestId, request } = message.params;
    const url = new URL(request.url);
    apiCalls.push({ method: request.method, path: url.pathname });
    const payload = fixture(url, request.method);
    let code =
      !authenticated &&
      ["/api/auth/me", "/api/auth/refresh"].includes(url.pathname)
        ? 401
        : request.method === "GET" && payload && !failed
          ? 200
          : request.url.includes("/auth/me")
            ? 200
            : request.method === "POST" &&
                createSuccess &&
                url.pathname === "/api/users"
              ? 201
              : request.method === "POST" &&
                  ((claimSuccess && url.pathname.endsWith("/claim")) ||
                    (completeSuccess && url.pathname.endsWith("/complete")))
                ? 200
                : 400;
    if (
      failed &&
      request.method === "GET" &&
      !url.pathname.endsWith("/auth/me")
    )
      code = 503;
    if (request.method !== "GET") {
      mutationCalls++;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (url.pathname === "/api/auth/logout") {
      authenticated = false;
      code = 204;
    }
    await send("Fetch.fulfillRequest", {
      requestId,
      responseCode: code,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body:
        code === 204
          ? ""
          : Buffer.from(
              JSON.stringify(
                code >= 200 && code < 300
                  ? payload
                  : {
                      message: failed
                        ? "Training network failure. Please retry."
                        : "Training mutation rejected; no operational data changed.",
                    },
              ),
            ).toString("base64"),
    });
  }
});
await send("Page.bringToFront");
await send("Runtime.enable");
await send("Page.enable");
await send("Fetch.enable", {
  patterns: [{ urlPattern: "http://127.0.0.1:5173/api/*" }],
});
const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
  return r.result.value;
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function page(path, width) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: width < 691,
  });
  await send("Page.navigate", { url: "http://127.0.0.1:5173" + path });
  await pause(500);
  for (let i = 0; i < 120; i++) {
    if (await evaluate('!!document.querySelector("h1")')) break;
    await pause(150);
  }
  await pause(150);
}
async function screenshot(name) {
  const r = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await fs.writeFile(`${output}/${name}.png`, Buffer.from(r.data, "base64"));
}
const results = [];
if (phase === "before") {
  for (const [r, path, width] of [
    ["ADMIN", "/home", 1440],
    ["ADMIN", "/people", 375],
    ["CUSTOMER", "/orders", 320],
  ]) {
    role = r;
    await page(path, width);
    await screenshot(`${r.toLowerCase()}-${width}`);
  }
} else {
  if (!process.argv.includes("--interactions-only")) {
    const routes = {
      ADMIN: [
        "/home",
        "/profile",
        "/people",
        "/people?person=3",
        "/stations",
        "/stations?branch=1",
        "/orders",
        "/orders?branch=1",
        "/orders/101?branch=1",
        "/attendance",
        "/shifts",
        "/reports?branch=1",
        "/fuel",
      ],
      MANAGER: [
        "/home",
        "/stations",
        "/people",
        "/orders",
        "/orders/101",
        "/attendance",
        "/reports",
      ],
      HR: ["/home", "/people", "/people?person=3", "/attendance", "/shifts"],
      EMPLOYEE: ["/home", "/attendance", "/shifts", "/orders", "/orders/101"],
      SECURITY: ["/home", "/profile"],
      CUSTOMER: ["/home", "/orders", "/orders/101", "/order-fuel", "/profile"],
    };
    const axe = await fs.readFile("node_modules/axe-core/axe.min.js", "utf8");
    for (const [r, paths] of Object.entries(routes)) {
      console.log(`Inspecting ${r} desktop and mobile routes`);
      role = r;
      for (const path of paths) {
        for (const viewport of [1440, 375]) {
          await page(path, viewport);
          const details = await evaluate(
            `({heading:document.querySelector('h1')?.textContent,overflow:document.documentElement.scrollWidth>innerWidth,alerts:[...document.querySelectorAll('[role="alert"]')].map(x=>x.textContent)})`,
          );
          if (!details.heading) {
            await screenshot("render-failure");
            console.log(
              JSON.stringify({
                errors,
                unknown: [...unknown],
                body: await evaluate("document.body.innerText"),
              }),
            );
          }
          assert(details.heading, `${r} ${path}: missing heading`);
          assert(!details.overflow, `${r} ${path}: page overflow`);
          await evaluate(axe);
          const a11y = await evaluate(
            `axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}).then(r=>r.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>n.target)})))`,
          );
          results.push({
            role: r,
            path,
            width: viewport,
            ...details,
            violations: a11y,
          });
        }
      }
    }
    for (const width of [320, 375, 768, 1024, 1440, 1920]) {
      for (const [r, path] of [
        ["ADMIN", "/people"],
        ["CUSTOMER", "/orders"],
        ["EMPLOYEE", "/attendance"],
      ]) {
        role = r;
        await page(path, width);
        const overflow = await evaluate(
          "document.documentElement.scrollWidth>innerWidth",
        );
        assert(!overflow, `${r} ${width}: overflow`);
        await screenshot(`${r.toLowerCase()}-${width}`);
        results.push({ role: r, path, width, overflow });
      }
    }
    authenticated = false;
    for (const path of [
      "/",
      "/login",
      "/register",
      "/forgot-password",
      "/reset-password",
    ]) {
      await page(path, 375);
      await evaluate(axe);
      const violations = await evaluate(
        `axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}).then(r=>r.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})))`,
      );
      await screenshot("public-" + (path === "/" ? "home" : path.slice(1)));
      results.push({ role: "public", path, width: 375, violations });
    }
    authenticated = true;
  }
  role = "CUSTOMER";
  await page("/orders?status=PENDING&limit=5", 375);
  await evaluate(
    `[...document.querySelectorAll('a')].find(link=>link.textContent==='View Details').click()`,
  );
  await pause(200);
  assert(
    await evaluate(
      `document.querySelector('nav[aria-label="Breadcrumb"] a[href^="/orders"]').getAttribute('href').includes('status=PENDING')`,
    ),
  );
  await evaluate(
    `[...document.querySelectorAll('a')].find(link=>link.textContent==='My Orders').click()`,
  );
  await pause(200);
  assert(
    await evaluate(
      `document.querySelector('select[aria-label="Order status"]').value==='PENDING' && document.querySelector('select[aria-label="Orders per page"]').value==='5'`,
    ),
  );
  results.push({
    interactions: [
      "Customer history filters survive detail and back navigation",
    ],
  });
  role = "ADMIN";
  await page("/orders/101?branch=1&from=2026-11-20&status=PENDING", 375);
  assert(
    await evaluate(
      `document.querySelector('nav[aria-label="Main navigation"] a[aria-current="page"]').getAttribute('href')==='/orders'`,
    ),
  );
  assert(
    await evaluate(
      `document.querySelector('nav[aria-label="Breadcrumb"] [aria-current]').textContent==='Order details' && document.querySelector('nav[aria-label="Breadcrumb"] a[href^="/orders"]').getAttribute('href').includes('from=2026-11-20')`,
    ),
  );
  await page("/people?person=3", 375);
  assert(
    await evaluate(
      `document.querySelector('nav[aria-label="Breadcrumb"] [aria-current]').textContent==='Training Employee'`,
    ),
  );
  results.push({
    interactions: [
      "Active sidebar, named entity breadcrumbs and detail back context",
    ],
  });
  await page("/profile", 1440);
  const components = await evaluate(
    `import('/scripts/component-checks.jsx').then(module=>module.runComponentChecks())`,
  );
  results.push({ interactions: components });
  await page("/orders?branch=1", 1440);
  await evaluate(
    `{ const field=document.querySelector('input[type=date]');field.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'2026-11-20');field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true})); }`,
  );
  await pause(150);
  assert(
    await evaluate(
      `document.activeElement===document.querySelector('input[type=date]')&&location.search.includes('2026-11-20')`,
    ),
  );
  const filtersBefore = apiCalls.length;
  await evaluate(
    `{ const field=document.querySelectorAll('input[type=date]')[1];Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'2026-11-19');field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true})); }`,
  );
  await pause(150);
  assert.equal(apiCalls.length, filtersBefore);
  assert(
    await evaluate(
      `document.body.textContent.includes('End date cannot be earlier')`,
    ),
  );
  await page("/people", 375);
  await evaluate(`document.querySelector('.mobile-menu').click()`);
  await pause(80);
  assert(
    await evaluate(
      `document.querySelector('.mobile-menu').getAttribute('aria-expanded')==='true'`,
    ),
  );
  await evaluate(`document.querySelector('#main-navigation a').focus()`);
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await pause(80);
  assert(
    await evaluate(
      `document.querySelector('.mobile-menu').getAttribute('aria-expanded')==='false'&&document.activeElement===document.querySelector('.mobile-menu')`,
    ),
  );
  await page("/stations?branch=1", 375);
  await evaluate(
    `[...document.querySelectorAll('button')].find(button=>button.textContent==='Deactivate station').click()`,
  );
  await pause(80);
  assert(
    await evaluate(
      `document.querySelector('dialog[open]')?.contains(document.activeElement)`,
    ),
  );
  await evaluate(`document.querySelector('.mobile-menu').focus()`);
  assert(
    await evaluate(
      `document.querySelector('dialog[open]')?.contains(document.activeElement)`,
    ),
  );
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await pause(80);
  assert(
    await evaluate(
      `!document.querySelector('dialog[open]')&&document.activeElement.textContent==='Deactivate station'`,
    ),
  );
  await evaluate(
    `[...document.querySelectorAll('button')].find(button=>button.textContent==='Deactivate station').click()`,
  );
  await evaluate(`document.querySelector('dialog .danger').click()`);
  await pause(40);
  assert(await evaluate(`document.querySelector('dialog .danger').disabled`));
  await pause(500);
  assert(
    await evaluate(`!!document.querySelector('dialog[open] [role="alert"]')`),
  );
  await screenshot("confirmation-error");
  await evaluate(
    `[...document.querySelectorAll('dialog button')].find(button=>button.textContent==='Keep current settings').click()`,
  );
  await page("/people", 1440);
  await evaluate(`document.querySelector('.form-grid').requestSubmit()`);
  await pause(80);
  assert(
    await evaluate(
      `!!document.querySelector('.form-grid [aria-invalid="true"]')`,
    ),
  );
  createSuccess = true;
  const before = mutationCalls;
  await evaluate(
    `{const form=document.querySelector('.form-grid');for(const [key,value]of Object.entries({name:'Training Account',email:'created@example.test',password:'SyntheticPassword123!'})){const field=form.elements[key];Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,value);field.dispatchEvent(new Event('input',{bubbles:true}));}const station=[...form.querySelectorAll('select')].find(select=>select.required);station.value='1';station.dispatchEvent(new Event('change',{bubbles:true}));}`,
  );
  await pause(80);
  await evaluate(
    `document.querySelector('.form-grid').requestSubmit();document.querySelector('.form-grid').requestSubmit();`,
  );
  await pause(600);
  assert.equal(mutationCalls, before + 1);
  assert(
    await evaluate(
      `document.body.textContent.includes('Staff account created.')`,
    ),
  );
  createSuccess = false;
  await evaluate(
    `[...document.querySelectorAll('button')].find(button=>button.textContent==='Sign out').click()`,
  );
  await pause(500);
  assert(
    await evaluate(
      `!!document.querySelector('nav[aria-label="Public navigation"]')`,
    ),
  );
  authenticated = true;
  role = "EMPLOYEE";
  claimSuccess = true;
  await page("/orders", 375);
  await evaluate(
    `[...document.querySelectorAll('button')].find(button=>button.textContent==='Claim').click()`,
  );
  await pause(600);
  assert(await evaluate(`document.body.textContent.includes('claimed.')`));
  claimSuccess = false;
  await evaluate(
    `[...document.querySelectorAll('button')].find(button=>button.textContent==='My Work').click()`,
  );
  await pause(80);
  await evaluate(
    `[...document.querySelectorAll('button')].find(button=>button.textContent==='Complete').click()`,
  );
  await evaluate(
    `[...document.querySelectorAll('button')].find(button=>button.textContent==='Confirm completion').click()`,
  );
  await pause(600);
  assert(
    await evaluate(
      `document.body.textContent.includes('Complete order #101?')&&!!document.querySelector('[role="alert"]')`,
    ),
  );
  completeSuccess = true;
  await evaluate(
    `[...document.querySelectorAll('button')].find(button=>button.textContent==='Confirm completion').click()`,
  );
  await pause(600);
  assert(
    await evaluate(
      `document.body.textContent.includes('Order #101 completed.')&&!document.body.textContent.includes('Complete order #101?')`,
    ),
  );
  completeSuccess = false;
  Object.assign(order, {
    status: "PENDING",
    assignedEmployeeId: null,
    claimedAt: null,
    completedAt: null,
  });
  restricted = true;
  for (const accountRole of [
    "ADMIN",
    "HR",
    "MANAGER",
    "EMPLOYEE",
    "SECURITY",
    "CUSTOMER",
  ]) {
    role = accountRole;
    await page("/orders/101", 375);
    assert.equal(
      await evaluate(`document.querySelector('h1').textContent`),
      "Access unavailable",
    );
    assert(
      await evaluate(
        `!document.querySelector('nav[aria-label="Breadcrumb"] a[href^="/orders"]')`,
      ),
    );
  }
  restricted = false;
  results.push({
    interactions: [
      "Employee claim and completion; failed confirmation stays open",
      "Restricted direct links and breadcrumbs for all six roles",
      "Filter URL edits retain focus and invalid historical ranges trigger no request",
      "Mobile disclosure keyboard recovery",
      "Native dialog focus containment/Escape/restoration",
      "Failed deactivation preserves confirmation and error",
      "Required field feedback",
      "Valid synthetic creation and duplicate guard",
      "Synthetic logout navigates to public home",
    ],
  });
  role = "ADMIN";
  empty = true;
  await page("/people", 375);
  await screenshot("empty-people");
  empty = false;
  failed = true;
  await page("/people", 375);
  await screenshot("failed-people");
  failed = false;
}
assert.equal(consoleErrors.length, 0, "Unexpected browser console errors");
assert.equal(errors.length, 0, "Unexpected browser exceptions");
assert.equal(
  results.filter((row) => row.violations?.length).length,
  0,
  "Accessibility violations",
);
assert.equal(unknown.size, 0, "Unknown fixture routes");
await fs.writeFile(
  `${output}/${process.argv.includes("--interactions-only") ? "results-interactions" : "results"}.json`,
  JSON.stringify(
    { results, unknown: [...unknown], errors, consoleErrors },
    null,
    2,
  ),
);
socket.close();
await fetch("http://127.0.0.1:9333/json/close/" + target.id);
console.log(
  JSON.stringify({
    phase,
    pages: results.length,
    unknown: [...unknown],
    errors,
    violations: results
      .filter((x) => x.violations?.length)
      .map((x) => ({ role: x.role, path: x.path, violations: x.violations })),
  }),
);
