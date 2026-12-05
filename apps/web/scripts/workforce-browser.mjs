// Real React/Express/PostgreSQL acceptance. No intercepted application requests.
import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
let input = "";
for await (const part of process.stdin) input += part;
const fixture = JSON.parse(input),
  origin = "http://127.0.0.1:5174",
  output = "outputs/workforce";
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

const moveDate = (v, n) => {
  const d = new Date(v + "T12:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
async function selectWeek() {
  for (let i = 0; i < 3; i++) {
    if (
      await evaluate(
        `document.body.textContent.includes(${JSON.stringify(fixture.week + " to " + moveDate(fixture.week, 6))})`,
      )
    )
      return;
    await click("Next week");
  }
  throw Error("Weekly navigation failed");
}
async function logout() {
  await evaluate(
    "fetch('/api/auth/logout',{method:'POST',credentials:'include',headers:{'X-CSRF-Protection':'1'}}).then(()=>true)",
  );
  await send("Network.clearBrowserCookies");
}
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.clearBrowserCookies");
  stage = "HR schedule";
  await login(fixture.hr);
  await navigate("/shifts");
  await selectWeek();
  await field("Scheduling station", fixture.stationId, "Create future shift");
  await field("Scheduling employee", fixture.employeeId, "Create future shift");
  const start = fixture.day + "T18:00",
    end = moveDate(fixture.day, 1) + "T02:00";
  await field("Shift starts (Beirut)", start, "Create future shift");
  await field("Shift ends (Beirut)", end, "Create future shift");
  await click("Create shift", "Create future shift");
  await until(
    "document.body.textContent.includes('Shift saved.')",
    "HR create failed",
  );
  const records = await api(
    "/shifts?employeeId=" +
      fixture.employeeId +
      "&from=" +
      fixture.day +
      "&to=" +
      moveDate(fixture.day, 1),
  );
  const id = records.data.shifts.find((s) =>
    s.startsAt.startsWith(fixture.day + "T16:00"),
  ).id;
  checks.push("HR creates overnight shift through real form");
  stage = "overlap feedback";
  await field("Shift starts (Beirut)", start, "Create future shift");
  await field("Shift ends (Beirut)", end, "Create future shift");
  await click("Create shift", "Create future shift");
  await until(
    `document.body.textContent.includes('overlapping shift #${id}')`,
    "Concrete overlap feedback missing",
  );
  checks.push("Overlap preserves form and identifies shift");
  stage = "editing";
  await click("Edit shift #" + id);
  await field(
    "Shift ends (Beirut)",
    moveDate(fixture.day, 1) + "T01:00",
    "Edit shift #" + id,
  );
  await click("Save shift", "Edit shift #" + id);
  await until(
    "!document.querySelector('h2')?.textContent.includes('Edit shift') && document.body.textContent.includes('Shift saved.')",
    "Edit did not complete",
  );
  checks.push("HR edits future shift");
  await field("Station", fixture.stationId, "Workforce schedule");
  await field("Employee", fixture.employeeId, "Workforce schedule");
  await until(
    `document.querySelectorAll('.shift-card').length>0`,
    "Filtered calendar absent",
  );
  checks.push("Station and employee filters");
  await responsive("/shifts", "hr-weekly-schedule");
  stage = "Employee weekly schedule";
  await logout();
  await login(fixture.employee);
  await navigate("/shifts");
  await selectWeek();
  await until(
    `document.body.textContent.includes('#${id}')`,
    "Employee cannot see scheduled shift",
  );
  await click("Next week");
  await until(
    `document.body.textContent.includes('#${id}')`,
    "Cross-week shift not visible",
  );
  assert(
    !(await evaluate("document.body.textContent.includes('Create shift')")),
  );
  checks.push(
    "Employee sees overnight and cross-week shift without management actions",
  );
  stage = "Cancellation";
  await logout();
  await login(fixture.hr);
  await navigate("/shifts");
  await selectWeek();
  await click("Cancel shift #" + id);
  await until(
    '!!document.querySelector("dialog[open]")',
    "Cancel confirmation missing",
  );
  await evaluate(
    `document.querySelector('dialog[open]').querySelector('button.danger').click()`,
  );
  await until(
    "document.body.textContent.includes('Shift cancelled.')",
    "Cancel failed",
  );
  const history = await api(
    "/shifts?status=cancelled&employeeId=" + fixture.employeeId,
  );
  assert(history.data.shifts.some((s) => s.id === id && s.cancelledAt));
  checks.push("HR cancellation retains history");
  await logout();
  await login(fixture.employee);
  await navigate("/shifts");
  await selectWeek();
  await pause(700);
  assert(!(await evaluate(`document.body.textContent.includes('#${id}')`)));
  checks.push("Cancellation removed from employee active calendar");
  stage = "Manager dashboard";
  await logout();
  await login(fixture.manager);
  await navigate("/home");
  await until(
    "document.body.textContent.includes('Confirmed payments today')",
    "Operational dashboard missing",
  );
  assert(
    await evaluate(
      "document.body.textContent.includes('USD')&&document.body.textContent.includes('LBP')",
    ),
  );
  await click("Assign #" + fixture.pendingId);
  await field("Employee to assign", fixture.employeeId, "Assign employee");
  await click("Assign employee", "Assign employee");
  await until(
    "document.body.textContent.includes('Order assigned successfully.')",
    "Dashboard assignment failed",
  );
  const metrics = await api(
    "/manager/stations/" + fixture.stationId + "/dashboard",
  );
  assert.equal(metrics.data.orders.unassigned, 0);
  assert.equal(metrics.data.orders.inProgress, 1);
  checks.push("Manager assignment refreshes real operational metrics");
  await responsive("/home", "manager-operations");
  await responsive("/shifts", "manager-readonly-schedule");
  assert(
    !(await evaluate("document.body.textContent.includes('Create shift')")),
  );
  checks.push("Manager station schedule is read only");
  await writeFile(
    output + "/browser-report.json",
    JSON.stringify({ passed: true, checks }, null, 2),
  );
  console.log(JSON.stringify({ browserPassed: true, checks: checks.length }));
} catch (error) {
  console.error(
    JSON.stringify({ browserPassed: false, stage, reason: error.message }),
  );
  await screenshot("failure").catch(() => {});
  await writeFile(
    output + "/browser-report.json",
    JSON.stringify(
      { passed: false, checks, stage, reason: error.message },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  await send("Network.clearBrowserCookies");
  await send("Page.close");
  ws.close();
}
