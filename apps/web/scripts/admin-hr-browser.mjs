// Real React/Express/PostgreSQL acceptance. No intercepted application requests.
import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
let input = "";
for await (const part of process.stdin) input += part;
const fixture = JSON.parse(input),
  origin = "http://127.0.0.1:5174",
  output = "outputs/admin-hr";
await mkdir(output, { recursive: true });
const target = await (
  await fetch("http://127.0.0.1:9340/json/new?about:blank", { method: "PUT" })
).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let sequence = 0,
  stage = "initialization";
const pending = new Map(),
  checks = [];
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
ws.addEventListener("message", (message) => {
  const v = JSON.parse(message.data);
  if (!v.id) return;
  const p = pending.get(v.id);
  pending.delete(v.id);
  if (v.error) p?.reject(Error("Browser protocol failed"));
  else p?.resolve(v.result);
});
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw Error("Browser evaluation failed");
  return r.result.value;
}
async function until(expression, message, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await evaluate(expression).catch(() => false)) return;
    await pause(150);
  }
  throw Error(message);
}
async function navigate(path) {
  await send("Page.navigate", { url: origin + path });
  await until('!!document.querySelector("h1")', "Page failed");
  await pause(300);
}
const root = (title) =>
  title
    ? `[...document.querySelectorAll('section.panel')].find(s=>s.querySelector('h2')?.textContent===${JSON.stringify(title)})`
    : "document";
async function field(label, value, title) {
  const expression = `{const r=${root(title)};const e=[...(r?.querySelectorAll('label')||[])].find(l=>l.querySelector('span')?.textContent.replaceAll('*','').trim()===${JSON.stringify(label)})?.querySelector('input,select,textarea');if(!e || (e.tagName==='SELECT' && ![...e.options].some(o=>o.value===${JSON.stringify(String(value))} && !o.disabled)))false;else{const p=e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(String(value))});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));true;}}`;
  await until(`!!${root(title)}`, "Form missing");
  await until(expression, `Field missing: ${label}`);
  await pause(80);
}
async function click(text, title) {
  const expression = `[...(${root(title)})?.querySelectorAll('button,a')||[]].find(b=>b.textContent.trim()===${JSON.stringify(text)} && !b.disabled)`;
  await until(`!!(${expression})`, `Action unavailable: ${text}`);
  await evaluate(`(${expression}).click()`);
}
async function api(path, method = "GET", body) {
  return evaluate(
    `fetch(${JSON.stringify("/api" + path)},{method:${JSON.stringify(method)},credentials:'include',headers:{'Content-Type':'application/json','X-CSRF-Protection':'1'},${body === undefined ? "" : "body:" + JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json()}))`,
  );
}
async function login(email) {
  await navigate("/login");
  await until('!!document.querySelector("input[name=email]")', "Login missing");
  await evaluate(
    `{const e=document.querySelector('input[name=email]'),p=document.querySelector('input[name=password]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(email)});e.dispatchEvent(new Event('input',{bubbles:true}));Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(p,${JSON.stringify(fixture.password)});p.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('form').requestSubmit();}`,
  );
  await until('location.pathname==="/home"', "Real login failed");
}
async function screenshot(name) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(`${output}/${name}.png`, Buffer.from(r.data, "base64"));
}
async function responsive(path, name) {
  await navigate(path);
  for (const width of [1440, 900, 390]) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: width === 390,
    });
    await pause(250);
    assert(
      await evaluate("document.documentElement.scrollWidth<=innerWidth+1"),
      `${name} overflows at ${width}`,
    );
    await screenshot(`${name}-${width}`);
  }
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  checks.push(`${name}: desktop, tablet and mobile without page overflow`);
}
async function run() {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.clearBrowserCookies");
  await login(fixture.admin);
  if (fixture.phase === 1) {
    stage = "people";
    await navigate("/people");
    await until('!!document.querySelector("tbody tr")', "People missing");
    for (const term of [
      "Leila",
      "Haddad",
      "Leila Haddad",
      "leila.haddad@admin-hr-qa.example.invalid",
      String(fixture.employeeId),
    ]) {
      await field("Name, email or user ID", term, "People directory");
      await until(
        `document.querySelectorAll('tbody tr').length===1 && document.querySelector('tbody').textContent.includes('Leila Haddad') && new URLSearchParams(location.search).get('search')===${JSON.stringify(term)}`,
        "Debounced People search failed",
      );
    }
    await click("Reset filters", "People directory");
    await field("Name, email or user ID", "Leila", "People directory");
    await field("Role", "EMPLOYEE", "People directory");
    await field("Account status", "true", "People directory");
    await field("Station", fixture.stationId, "People directory");
    await until(
      `new URLSearchParams(location.search).get('stationId')==='${fixture.stationId}' && new URLSearchParams(location.search).get('role')==='EMPLOYEE' && new URLSearchParams(location.search).get('isActive')==='true' && new URLSearchParams(location.search).get('search')==='Leila' && document.querySelectorAll('tbody tr').length===1`,
      "Combined filters failed",
    );
    await click("Leila Haddad", "People directory");
    await click("Back to people");
    await until(
      `new URLSearchParams(location.search).get('role')==='EMPLOYEE' && !new URLSearchParams(location.search).has('person')`,
      "Context filters lost",
    );
    await click("Reset filters", "People directory");
    await field("Name, email or user ID", "Alpha", "People directory");
    await until(
      `document.body.textContent.includes('23 matching users')`,
      "Filtered count wrong",
    );
    await click("Next");
    await until(
      `document.body.textContent.includes('Page 2 of 2') && document.querySelectorAll('tbody tr').length===3`,
      "Filtered pagination failed",
    );
    await click("Reset filters", "People directory");
    assert(
      await evaluate(
        `![...document.querySelector('#create-staff-account').querySelectorAll('option')].some(o=>o.value==='ADMIN')`,
      ),
    );
    assert((await api("/users?role=ADMIN")).data.users.length >= 2);
    assert.equal(
      (
        await api(`/users/${fixture.employeeId}`, "PATCH", {
          role: "ADMIN",
          name: "Forbidden",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await api(`/users/${fixture.employeeId}`, "PATCH", {
          roleId: 41,
          name: "Forbidden",
        })
      ).status,
      400,
    );
    checks.push(
      "People name/email/ID, combined filters, reset, contextual back, pagination, role-view/assignment separation and real API bypass rejection",
    );
    await responsive("/people", "people");
    stage = "stations";
    await navigate("/stations");
    await field(
      "Station name, ID or address",
      fixture.stationId,
      "Branch directory",
    );
    await until(
      `document.querySelectorAll('tbody tr').length===1 && document.querySelector('tbody').textContent.includes('Alpha Beirut')`,
      "Station ID search failed",
    );
    await click("Reset filters", "Branch directory");
    await field("Manager search", "Rana", "Branch directory");
    await until(
      `!!document.querySelector('option[value="${fixture.managerId}"]')`,
      "Manager search failed",
    );
    await field("Manager", fixture.managerId, "Branch directory");
    await field("Station status", "true", "Branch directory");
    await until(
      `document.querySelectorAll('tbody tr').length===1 && document.querySelector('tbody').textContent.includes('Alpha Beirut')`,
      "Manager/status filter failed",
    );
    await click("Reset filters", "Branch directory");
    await field("Manager", "unassigned", "Branch directory");
    await until(
      `document.querySelectorAll('tbody tr').length===1 && document.querySelector('tbody').textContent.includes('Beta Tripoli')`,
      "Unassigned manager failed",
    );
    await click("Reset filters", "Branch directory");
    await field("Station status", "false", "Branch directory");
    await until(
      `document.querySelector('tbody').textContent.includes('Gamma Archive')`,
      "Inactive station hidden",
    );
    checks.push(
      "Station ID, searchable manager, status and unassigned filters",
    );
    await responsive("/stations", "stations");
    stage = "pricing-auto";
    await navigate("/fuel");
    await until(
      `document.body.textContent.includes('Last successful reference synchronization') && document.body.textContent.includes('100 LBP')`,
      "Current reference overview missing",
    );
    await click("Pricing configuration");
    const title = "Petrol 95 RON · LBP pricing";
    await field("Management mode", "AUTOMATIC", title);
    await field("Reference series", "provider:qa-retail", title);
    await field("Markup (basis points)", "1000", title);
    await click("Preview automatic price", title);
    await until(
      `document.body.textContent.includes('Preview: 110 LBP')`,
      "Price preview incorrect",
    );
    await click("Save pricing configuration", title);
    await until(
      `document.body.textContent.includes('Automatic pricing saved.')`,
      "Automatic save failed",
    );
    checks.push(
      "Pricing overview, sync metadata, explicit series/markup preview and persisted automatic configuration",
    );
    await click("Sign out");
    await login(fixture.hr);
    stage = "hr";
    await navigate("/people");
    await until(
      '!!document.querySelector("#create-staff-account")',
      "HR form missing",
    );
    assert(
      await evaluate(
        `document.querySelector('#create-staff-account').textContent.includes('Employee (read only)')`,
      ),
    );
    assert(
      await evaluate(
        `![...document.querySelector('#create-staff-account').querySelectorAll('option')].some(o=>['ADMIN','MANAGER'].includes(o.value))`,
      ),
    );
    await field("Full name", "Browser HR Employee", "Create staff account");
    await field(
      "Work email",
      "browser.hr@admin-hr-qa.example.invalid",
      "Create staff account",
    );
    await field("Initial password", fixture.password, "Create staff account");
    await field("Station", fixture.stationId, "Create staff account");
    await click("Create account", "Create staff account");
    await until(
      `document.body.textContent.includes('Staff account created.')`,
      "HR employee creation failed",
    );
    await field(
      "Name, email or user ID",
      "Browser HR Employee",
      "People directory",
    );
    await until(
      `document.querySelector('tbody')?.textContent.includes('Browser HR Employee')`,
      "Created HR employee absent",
    );
    await click("Browser HR Employee", "People directory");
    await field("Destination station", fixture.unassignedStationId);
    await click("Transfer employee");
    await click("Confirm transfer");
    await until(
      `document.body.textContent.includes('Employee transferred.')`,
      "HR transfer failed",
    );
    for (const role of ["ADMIN", "MANAGER"])
      assert.equal(
        (
          await api("/users", "POST", {
            name: "Forbidden",
            email: `forbidden.${role}@qa.invalid`,
            password: fixture.password,
            role,
            stationId: null,
          })
        ).status,
        403,
      );
    checks.push(
      "HR fixed Employee role, real employee creation/transfer, direct privileged-role denial",
    );
  }
  if (fixture.phase === 2) {
    stage = "pricing-manual";
    await navigate("/fuel");
    await until(
      `document.body.textContent.includes('AUTOMATIC') && [...document.querySelectorAll('td')].some(e=>e.textContent==='110')`,
      "Background price application absent",
    );
    await click("Pricing configuration");
    const title = "Petrol 95 RON · LBP pricing";
    await field("Management mode", "MANUAL", title);
    await click("Save pricing configuration", title);
    await until(
      `document.body.textContent.includes('Manual pricing saved.')`,
      "Manual transition failed",
    );
    checks.push(
      "Background-derived selling price visible; manual transition saved",
    );
  }
  if (fixture.phase === 3) {
    stage = "pricing-history-failure";
    await navigate("/fuel");
    await until(
      `document.body.textContent.includes('120 LBP') && [...document.querySelectorAll('td')].some(e=>e.textContent==='110')`,
      "Manual mode changed price or reference did not refresh",
    );
    await click("Price history");
    await until(
      `document.body.textContent.includes('AUTOMATIC') && document.body.textContent.includes('MANUAL')`,
      "History origins missing",
    );
    assert(
      await evaluate(
        `![...document.querySelectorAll('td')].some(e=>e.textContent==='999 LBP')`,
      ),
    );
    await click("Pricing configuration");
    const title = "Road diesel · LBP pricing";
    await field("Management mode", "AUTOMATIC", title);
    await field("Reference series", "provider:qa-retail", title);
    await field("Markup (basis points)", "1000", title);
    await click("Preview automatic price", title);
    await until(
      `document.body.textContent.includes('Future scheduled tariffs conflict')`,
      "Scheduled conflict missing",
    );
    const before = (await api("/fuel-prices/overview")).data.sync
      .lastSucceededAt;
    await click("Refresh reference prices");
    await until(
      `document.body.textContent.includes('QA reference provider unavailable')`,
      "Provider error feedback missing",
    );
    const after = await api("/fuel-prices/overview");
    assert.equal(after.data.sync.lastSucceededAt, before);
    assert.equal(
      after.data.fuels[0].currencies.find((c) => c.currency === "LBP").current
        .unitPriceMinor,
      110,
    );
    checks.push(
      "Manual mode preserves prices after reference refresh; history, scheduled conflict and provider failure retain last successful data",
    );
    await responsive("/fuel", "pricing");
    await click("Pricing configuration");
    for (const width of [1440, 900, 390]) {
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: width === 390,
      });
      await pause(200);
      assert(
        await evaluate("document.documentElement.scrollWidth<=innerWidth+1"),
        "Pricing configuration overflows",
      );
      await screenshot(`pricing-configuration-${width}`);
    }
    checks.push("Pricing configuration desktop/tablet/mobile layout");
  }
  await writeFile(
    `${output}/browser-phase-${fixture.phase}.json`,
    JSON.stringify({ passed: true, checks }, null, 2),
  );
  console.log(
    JSON.stringify({
      browserPhase: fixture.phase,
      passed: true,
      checks: checks.length,
    }),
  );
}
try {
  await run();
} catch (error) {
  await writeFile(
    `${output}/browser-phase-${fixture.phase}.json`,
    JSON.stringify({ passed: false, stage, checks }, null, 2),
  );
  console.error(
    JSON.stringify({
      browserPhase: fixture.phase,
      passed: false,
      stage,
      reason: error instanceof Error ? error.message : "Browser failure",
    }),
  );
  process.exitCode = 1;
  await screenshot(`failure-${fixture.phase}`).catch(() => {});
} finally {
  ws.close();
  await fetch("http://127.0.0.1:9340/json/close/" + target.id);
}
