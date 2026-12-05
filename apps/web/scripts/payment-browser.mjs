// Opt-in actual local API + Stripe sandbox browser acceptance, driven by the
// isolated API QA runner. No request interception and no production credentials.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const fixture = JSON.parse(input);
const origin = fixture.origin ?? "http://127.0.0.1:5174";
assert(
  ["http://127.0.0.1:5174", "http://127.0.0.1:5173"].includes(origin),
  "Local QA origins only",
);
const output = "outputs/order-payment";
await mkdir(output, { recursive: true });
const target = await (
  await fetch("http://127.0.0.1:9333/json/new?about:blank", { method: "PUT" })
).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0,
  stage = "initialization";
let attemptedReturn = false,
  reconciliationRequests = 0;
const pending = new Map(),
  checks = [],
  frames = new Map();
const paymentActions = ["Pay with Stripe", "Retry payment", "Continue payment"];
const actionExpression = `[...document.querySelectorAll('button')].filter(b=>${JSON.stringify(paymentActions)}.includes(b.textContent.trim()))`;
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(
      JSON.stringify({
        id,
        method,
        params,
        ...(sessionId ? { sessionId } : {}),
      }),
    );
  });
}
ws.addEventListener("message", (e) => {
  const v = JSON.parse(e.data);
  if (v.method === "Network.requestWillBeSent") {
    const url = v.params.request.url;
    if (url.startsWith(origin + "/orders/") && url.includes("checkout=return"))
      attemptedReturn = true;
    if (url.includes("/payment/reconcile")) reconciliationRequests++;
  }
  if (v.id) {
    const p = pending.get(v.id);
    pending.delete(v.id);
    if (v.error) p?.reject(Error("Browser protocol operation failed"));
    else p?.resolve(v.result);
  } else if (
    v.method === "Target.attachedToTarget" &&
    v.params.targetInfo.type === "iframe"
  ) {
    const s = v.params.sessionId;
    send("Runtime.enable", {}, s).catch(() => {});
    send(
      "Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
      s,
    ).catch(() => {});
  } else if (
    v.method === "Runtime.executionContextCreated" &&
    v.params.context.auxData?.isDefault
  ) {
    const c = v.params.context;
    frames.set(`${v.sessionId || "main"}:${c.id}`, {
      sessionId: v.sessionId,
      contextId: c.id,
    });
  } else if (v.method === "Runtime.executionContextDestroyed")
    frames.delete(`${v.sessionId || "main"}:${v.params.executionContextId}`);
});
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function evaluate(expression, sessionId) {
  const r = await send(
    "Runtime.evaluate",
    {
      expression,
      returnByValue: true,
      awaitPromise: true,
      ...(sessionId?.contextId ? { contextId: sessionId.contextId } : {}),
    },
    sessionId?.sessionId,
  );
  if (r.exceptionDetails) throw Error("Browser evaluation failed");
  return r.result.value;
}
async function until(expression, label, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await evaluate(expression).catch(() => false)) return;
    await pause(200);
  }
  throw Error(label);
}
async function navigate(path) {
  await send("Page.navigate", { url: origin + path });
  await until(`!!document.querySelector('h1')`, "Page did not render");
  await pause(300);
}
async function click(text, twice = false) {
  await until(
    `[...document.querySelectorAll('button,a')].some(b=>b.textContent.trim()===${JSON.stringify(text)} && !b.disabled)`,
    "Action unavailable",
  );
  await evaluate(
    `{const b=[...document.querySelectorAll('button,a')].find(b=>b.textContent.trim()===${JSON.stringify(text)}); b.click(); ${twice ? "b.click();" : ""}}`,
  );
}
async function fill(selector, value, sessionId) {
  await evaluate(
    `{const e=document.querySelector(${JSON.stringify(selector)}); const prototype=e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(e,${JSON.stringify(String(value))});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}`,
    sessionId,
  );
}
async function field(label, value) {
  const selector = await evaluate(
    `{const e=[...document.querySelectorAll('label')].find(e=>e.querySelector('span')?.textContent.replaceAll('*','').trim()===${JSON.stringify(label)})?.querySelector('input,select,textarea');e?.id?'#'+CSS.escape(e.id):null}`,
  );
  assert(selector, `Missing field ${label}`);
  await fill(selector, value);
  await pause(50);
}
async function screenshot(name) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(`${output}/${name}.png`, Buffer.from(r.data, "base64"));
}
async function login(email) {
  await navigate("/login");
  await fill("input[name=email]", email);
  await fill("input[name=password]", fixture.password);
  await evaluate(`document.querySelector('form').requestSubmit()`);
  await until(
    `location.pathname==='/home' && !!document.querySelector('nav[aria-label="Main navigation"]')`,
    "Real login failed",
  );
}
async function api(path, method = "GET", body) {
  return evaluate(
    `fetch(${JSON.stringify("/api" + path)},{method:${JSON.stringify(method)},credentials:'include',headers:{'Content-Type':'application/json','X-CSRF-Protection':'1'},${body === undefined ? "" : "body:" + JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json()}))`,
  );
}
async function newOrder(delivery) {
  await navigate("/order-fuel");
  await until(
    `!!document.querySelector('select[aria-label="Station"] option[value="${fixture.stationId}"]')`,
    "Catalog unavailable",
  );
  await field("Order type", delivery ? "OUT_OF_STATION" : "IN_STATION");
  await field("Station", fixture.stationId);
  await field("Fuel type", fixture.fuelTypeId);
  if (delivery) {
    await field("Delivery address", "Isolated QA street, Beirut");
    await field("Contact phone", "+96170000000");
  } else {
    await until(
      `!![...document.querySelectorAll('select option')].find(e=>e.value==='${fixture.pumpId}' && e.textContent.includes('Pump'))`,
      "Pump unavailable",
    );
    await field("Pump", fixture.pumpId);
  }
  await field("Quantity (litres)", "3");
  await click("Request quotation");
  await until(
    `document.body.textContent.includes('Review quotation')`,
    "Quote missing",
  );
  await click("Confirm Order", true);
  await until(
    `new URLSearchParams(location.search).has('order')`,
    "Order not created",
  );
  const id = await evaluate(
    `Number(new URLSearchParams(location.search).get('order'))`,
  );
  await until(
    `${actionExpression}.some(b=>b.textContent.trim()==='Pay with Stripe')`,
    "Pay unavailable",
  );
  const own = await api("/orders/" + id);
  assert.equal(own.status, 200);
  assert.equal(own.data.order.station.id, fixture.stationId);
  if (fixture.amountMinor)
    assert.equal(own.data.order.orderedAmountMinor, fixture.amountMinor);
  else if (!fixture.normal)
    assert.equal(own.data.order.orderedAmountMinor, 597);
  assert.equal(own.data.order.status, "AWAITING_PAYMENT");
  assert.equal(own.data.order.paymentEligibility?.state, "pay");
  assert.equal(own.data.order.paymentEligibility.canCheckout, true);
  assert.equal(
    await evaluate(
      `document.body.textContent.includes('Awaiting cash payment')`,
    ),
    false,
  );
  assert.equal(
    await evaluate(
      `document.body.textContent.includes('Awaiting online payment')`,
    ),
    true,
  );
  assert.equal(
    own.data.order.fulfillmentType,
    delivery ? "OUT_OF_STATION" : "IN_STATION",
  );
  checks.push(
    delivery
      ? "Actual UI delivery creation, ownership, station and pricing"
      : "Actual UI in-station creation, pump and pricing",
  );
  return id;
}
async function openCheckout(expectedAction) {
  await until(
    `${actionExpression}.some(b=>!b.disabled)`,
    "Authoritative payment action unavailable",
  );
  const action = await evaluate(
    `${actionExpression}.find(b=>!b.disabled).textContent.trim()`,
  );
  if (expectedAction) assert.equal(action, expectedAction);
  await click(action, true);
  await until(
    `location.hostname==='checkout.stripe.com'`,
    "Hosted Stripe redirect failed",
    30000,
  );
  await pause(1800);
  const attachedSessions = [
    undefined,
    ...new Set([...frames.values()].map((v) => v.sessionId).filter(Boolean)),
  ];
  for (const sessionId of attachedSessions) {
    const tree = await send("Page.getFrameTree", {}, sessionId).catch(
      () => null,
    );
    const walk = async (node) => {
      if (!node) return;
      const world = await send(
        "Page.createIsolatedWorld",
        { frameId: node.frame.id, worldName: "payment-qa" },
        sessionId,
      ).catch(() => null);
      if (world?.executionContextId)
        frames.set(`qa:${sessionId}:${node.frame.id}`, {
          sessionId,
          contextId: world.executionContextId,
        });
      for (const child of node.childFrames || []) await walk(child);
    };
    await walk(tree?.frameTree);
  }
  let fields = [];
  for (let i = 0; i < 100; i++) {
    fields = [];
    for (const s of [undefined, ...frames.values()]) {
      const found = await evaluate(
        `[...document.querySelectorAll('input')].map(e=>({name:e.name,id:e.id,type:e.type})).filter(e=>e.type!=='hidden')`,
        s,
      ).catch(() => []);
      if (found.length) fields.push({ frame: s, inputs: found });
    }
    if (fields.length) break;
    await pause(200);
  }
  assert(fields.length, "Hosted checkout did not render inputs");
  console.log(JSON.stringify({ stage: "hosted-checkout-opened", fields }));
  checks.push(
    "Real Stripe sandbox Checkout URL opened in the same browser tab",
  );
  await screenshot("hosted-checkout-empty");
}
async function hostedPay(
  declined = false,
  { waitForConfirmation = true, noReturn = false } = {},
) {
  // Only Stripe's documented sandbox card numbers; no user payment data.
  for (const s of [undefined, ...frames.values()])
    await evaluate(
      `{const e=[...document.querySelectorAll('span,button,label,div')].find(e=>e.textContent.trim()==='Card');e?.click();}`,
      s,
    ).catch(() => {});
  for (const s of [undefined, ...frames.values()])
    await evaluate(
      `{const e=[...document.querySelectorAll('input[type=radio]')].find(e=>e.value==='card');e?.click();}`,
      s,
    ).catch(() => {});
  await pause(500);
  if (declined) await screenshot("hosted-card-form-empty");
  const hostedFields = [];
  for (const s of [undefined, ...frames.values()]) {
    const inputs = await evaluate(
      `[...document.querySelectorAll('input')].map(e=>({name:e.name,id:e.id,type:e.type}))`,
      s,
    ).catch(() => []);
    if (inputs.length) hostedFields.push({ frame: s, inputs });
  }
  console.log(JSON.stringify({ stage: "hosted-fields", fields: hostedFields }));
  for (const [selector, value] of [
    ["input[name=email]", "buyer@payment-qa.example.invalid"],
    [
      "#cardNumber,input[name=number]",
      declined ? "4000000000000002" : "4242424242424242",
    ],
    ["#cardExpiry,input[name=expiry]", "12/30"],
    ["#cardCvc,input[name=cvc]", "123"],
    ["#billingName,input[name=name]", "Sandbox QA"],
    ["#billingPostalCode,input[name=postalCode]", "10001"],
  ])
    for (const s of [undefined, ...frames.values()])
      if (
        await evaluate(
          `!!document.querySelector(${JSON.stringify(selector)})`,
          s,
        ).catch(() => false)
      )
        await fill(selector, value, s);
  let submitted = false;
  if (noReturn)
    await send("Network.setBlockedURLs", {
      urls: [origin + "/orders/*checkout=return*"],
    });
  for (const s of [undefined, ...frames.values()])
    if (
      await evaluate(
        `!!document.querySelector('button[type=submit]')`,
        s,
      ).catch(() => false)
    ) {
      await evaluate(
        `document.querySelector('button[type=submit]').click()`,
        s,
      );
      submitted = true;
      break;
    }
  assert(submitted, "Hosted submit control not found");
  if (noReturn) {
    const deadline = Date.now() + 45000;
    while (!attemptedReturn && Date.now() < deadline) await pause(250);
    assert(attemptedReturn, "Stripe did not attempt the blocked return");
    assert.equal(
      reconciliationRequests,
      0,
      "Blocked return must not reconcile",
    );
    await send("Network.setBlockedURLs", { urls: [] });
    await send("Page.navigate", { url: "about:blank" });
    checks.push(
      "Real sandbox payment with customer return navigation blocked: no return-page reconciliation",
    );
    return;
  }
  if (declined) {
    let declinedVisible = false;
    for (let i = 0; i < 100; i++) {
      for (const s of [undefined, ...frames.values()])
        if (
          await evaluate(
            `document.body.textContent.toLowerCase().includes('declined')`,
            s,
          ).catch(() => false)
        )
          declinedVisible = true;
      if (declinedVisible) break;
      await pause(200);
    }
    assert(declinedVisible, "Decline not shown");
    checks.push("Real sandbox declined payment remains on hosted checkout");
  } else {
    await until(
      `location.origin===${JSON.stringify(origin)} && location.search.includes('checkout=return')`,
      "Sandbox payment did not return",
      45000,
    );
    if (!waitForConfirmation) {
      await until(
        `document.body.textContent.includes('Payment processing') || document.body.textContent.includes('Verifying your payment')`,
        "Pending confirmation feedback missing",
      );
      assert.equal(
        await evaluate(
          `document.body.textContent.includes('Payment confirmed.')`,
        ),
        false,
      );
      assert.equal(await evaluate(`${actionExpression}.length`), 0);
      assert.equal(
        await evaluate(
          `document.body.textContent.includes('Awaiting cash payment')`,
        ),
        false,
      );
      checks.push(
        "Real paid provider return does not falsely confirm an unpaid local record",
      );
      return;
    }
    await until(
      `document.body.textContent.includes('Payment confirmed.')`,
      "Real signed webhook confirmation not observed",
      45000,
    );
    assert.equal(await evaluate(`${actionExpression}.length`), 0);
    assert.equal(
      await evaluate(
        `document.body.textContent.includes('Awaiting cash payment')`,
      ),
      false,
    );
    checks.push(
      "Sandbox payment, real CLI webhook and authoritative UI confirmation",
    );
  }
}
async function run() {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Page.bringToFront");
  await send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  for (const name of ["m7atati_access", "m7atati_refresh"])
    await send("Network.deleteCookies", { name, domain: "127.0.0.1" });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  stage = "customer-login";
  await login(fixture.customer);
  if (fixture.mode === "pay-saved-order") {
    stage = "provider-paid-local-unpaid";
    assert(
      Number.isSafeInteger(fixture.orderId),
      "Saved QA order identifier required",
    );
    await navigate(`/orders/${fixture.orderId}`);
    await openCheckout();
    await hostedPay(false, {
      waitForConfirmation: fixture.verifyReturn === true,
      noReturn: fixture.noReturn === true,
    });
    await writeFile(
      `${output}/browser-recovery-paid.json`,
      JSON.stringify(
        { passed: true, orderId: fixture.orderId, checks },
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify({ browserRecoveryPaid: true, checks: checks.length }),
    );
    return;
  }
  if (fixture.normal) {
    stage = "normal-customer-payment";
    const delivery = fixture.resumeOrder ?? (await newOrder(true));
    await writeFile(
      `${output}/browser-normal-partial.json`,
      JSON.stringify({ delivery }),
    );
    if (fixture.resumeOrder) await navigate(`/orders/${delivery}`);
    else {
      await openCheckout();
      await hostedPay(false);
    }
    const paid = (await api(`/orders/${delivery}`)).data.order;
    assert.equal(paid.status, "PENDING");
    assert.equal(paid.station.id, fixture.stationId);
    assert.equal(paid.paymentEligibility.state, "paid");
    await screenshot("normal-customer-paid");
    await click("Sign out");
    await login(fixture.employee);
    await navigate("/orders");
    await until(
      `document.body.textContent.includes('#${delivery}')`,
      "Normal station queue missing paid order",
    );
    await navigate(`/orders/${delivery}`);
    await click("Claim", true);
    await until(
      `document.body.textContent.includes('In progress')`,
      "Normal claim failed",
    );
    await navigate("/orders");
    await click("My Work");
    await until(
      `document.body.textContent.includes('#${delivery}')`,
      "Normal active work missing",
    );
    await navigate(`/orders/${delivery}`);
    await click("Complete");
    await click("Confirm completion", true);
    await until(
      `document.body.textContent.includes('Completed')`,
      "Normal completion failed",
    );
    await screenshot("normal-employee-completed");
    await click("Sign out");
    await login(fixture.customer);
    await navigate(`/orders/${delivery}`);
    await until(
      `document.body.textContent.includes('Completed')`,
      "Normal customer history stale",
    );
    assert.equal(
      (await api("/orders/mine?status=COMPLETED")).data.orders.some(
        (o) => o.id === delivery,
      ),
      true,
    );
    const assigned = await newOrder(true);
    await openCheckout();
    await hostedPay(false);
    await click("Sign out");
    await login(fixture.manager);
    await navigate(`/orders/${delivery}?branch=${fixture.stationId}`);
    await until(
      `document.body.textContent.includes('Completed')`,
      "Normal manager history stale",
    );
    await navigate(`/orders/${assigned}?branch=${fixture.stationId}`);
    await field("Employee to assign", fixture.employeeId);
    await click("Assign employee");
    await until(
      `document.body.textContent.includes('Order assigned successfully')`,
      "Normal manager assignment failed",
    );
    await click("Sign out");
    await login(fixture.employee);
    await navigate("/orders");
    await click("My Work");
    await until(
      `document.body.textContent.includes('#${assigned}')`,
      "Normal assigned work absent",
    );
    await navigate(`/orders/${assigned}`);
    await click("Complete");
    await click("Confirm completion");
    await until(
      `document.body.textContent.includes('Completed')`,
      "Normal assigned completion failed",
    );
    await click("Sign out");
    await login(fixture.foreign);
    assert.equal((await api(`/employee/orders/${delivery}`)).status, 404);
    await click("Sign out");
    await login(fixture.customer);
    for (const id of [delivery, assigned])
      assert.equal((await api(`/orders/${id}`)).data.order.status, "COMPLETED");
    checks.push(
      "Normal React 5173/API 4000: two real paid delivery orders; customer, station queue, employee claim/completion, manager assignment/completion, customer/manager history, foreign-station denial",
    );
    await writeFile(
      `${output}/browser-normal.json`,
      JSON.stringify({ passed: true, delivery, assigned, checks }, null, 2),
    );
    console.log(JSON.stringify({ normalAcceptance: true, delivery, assigned }));
    return;
  }
  if (fixture.reviewOrderId) {
    stage = "payment-review-ui";
    await navigate(`/orders/${fixture.reviewOrderId}`);
    await until(
      `document.body.textContent.includes('Payment under review')`,
      "Payment review feedback missing",
    );
    const reviewed = await api(`/orders/${fixture.reviewOrderId}`);
    assert.equal(reviewed.data.order.paymentEligibility.state, "review");
    assert.equal(reviewed.data.order.paymentEligibility.canCheckout, false);
    assert.equal(await evaluate(`${actionExpression}.length`), 0);
    assert.equal(
      await evaluate(
        `document.body.textContent.includes('Awaiting cash payment')`,
      ),
      false,
    );
    await screenshot("payment-review");
    checks.push(
      "Actual legacy payment-review status hides every checkout action",
    );
  }
  if (fixture.paidRecoveryOrderId) {
    stage = "payment-confirmed-ui";
    await navigate(`/orders/${fixture.paidRecoveryOrderId}`);
    await until(
      `document.body.textContent.includes('Payment confirmed.')`,
      "Recovered payment confirmation missing",
    );
    assert.equal(await evaluate(`${actionExpression}.length`), 0);
    checks.push("Authoritatively recovered paid order has no checkout action");
  }
  if (fixture.expiredOrderId) {
    stage = "expired-payment-ui";
    await navigate(`/orders/${fixture.expiredOrderId}`);
    const expired = await api(`/orders/${fixture.expiredOrderId}`);
    assert.equal(expired.status, 200);
    assert.equal(expired.data.order.paymentEligibility.canCheckout, true);
    const expected = { retry: "Retry payment", continue: "Continue payment" }[
      expired.data.order.paymentEligibility.state
    ];
    assert(
      expected,
      "Expired QA order should be safely retryable or have a replacement Session",
    );
    await until(
      `${actionExpression}.some(b=>b.textContent.trim()===${JSON.stringify(expected)})`,
      "Recovered expiry action missing",
    );
    assert.equal(
      await evaluate(
        `document.body.textContent.includes('Awaiting cash payment')`,
      ),
      false,
    );
    checks.push(
      "Safely recovered expired attempt exposes the authoritative retry/continue action",
    );
  }
  if (fixture.mode === "inspect-recovery-orders") {
    assert(
      fixture.reviewOrderId ||
        fixture.paidRecoveryOrderId ||
        fixture.expiredOrderId,
      "Recovery QA identifiers required",
    );
    await writeFile(
      `${output}/browser-recovery-status.json`,
      JSON.stringify({ passed: true, checks }, null, 2),
    );
    console.log(
      JSON.stringify({ browserRecoveryStatus: true, checks: checks.length }),
    );
    return;
  }
  stage = "delivery-order";
  const delivery = await newOrder(true);
  stage = "delivery-checkout";
  await openCheckout("Pay with Stripe");
  // Cancel navigation uses the actual implemented return route and reopens this
  // same order. Server/DB tests separately assert reuse of the provider identity.
  await navigate(`/orders/${delivery}?checkout=cancel`);
  await until(
    `document.body.textContent.includes('Checkout was closed. Your order is saved')`,
    "Cancellation message missing",
  );
  assert.equal(
    (await api(`/orders/${delivery}`)).data.order.status,
    "AWAITING_PAYMENT",
  );
  checks.push("Cancelled checkout retains the original unpaid order and retry");
  await openCheckout("Continue payment");
  stage = "declined-payment";
  await hostedPay(true);
  stage = "delivery-payment";
  await hostedPay(false);
  await screenshot("customer-paid");
  const history = await api("/orders/mine");
  assert(
    history.data.orders.some(
      (o) => o.id === delivery && o.status === "PENDING",
    ),
  );
  await click("Sign out");
  stage = "employee-login";
  await login(fixture.employee);
  await navigate("/orders");
  await until(
    `document.body.textContent.includes('#${delivery}')`,
    "Paid order absent from employee queue",
  );
  await click("Claim", true);
  await click("My Work");
  await until(
    `document.body.textContent.includes('#${delivery}')`,
    "Claimed work absent",
  );
  await click("Complete");
  await click("Confirm completion", true);
  await until(
    `document.body.textContent.includes('completed.')`,
    "Completion feedback missing",
  );
  checks.push("Actual employee UI queue, claim, My Work and completion");
  await screenshot("employee-completed");
  await click("Sign out");
  await login(fixture.customer);
  await navigate(`/orders/${delivery}`);
  await until(
    `document.body.textContent.includes('Completed')`,
    "Customer final state missing",
  );
  checks.push("Customer sees completed order/history");
  stage = "inside-station";
  const inside = await newOrder(false);
  await openCheckout();
  await hostedPay(false);
  await click("Sign out");
  await login(fixture.manager);
  await navigate(`/orders/${inside}`);
  // Manager station selection is route context, not inferred from an order ID.
  await navigate(`/orders/${delivery}?branch=${fixture.stationId}`);
  await until(
    `document.body.textContent.includes('Completed')`,
    "Manager completed history missing",
  );
  await screenshot("manager-completed");
  await navigate(`/orders/${inside}?branch=${fixture.stationId}`);
  const detail = await api(
    `/manager/stations/${fixture.stationId}/orders/${inside}`,
  );
  assert.equal(detail.status, 200);
  assert.equal(detail.data.order.status, "PENDING");
  await field("Employee to assign", fixture.employeeId);
  await click("Assign employee");
  await until(
    `document.body.textContent.includes('Order assigned successfully')`,
    "Manager UI assignment failed",
  );
  checks.push(
    "Manager actual UI sees completed history and assigns paid in-station order",
  );
  await click("Sign out");
  await login(fixture.employee);
  await navigate("/orders");
  await click("My Work");
  await until(
    `document.body.textContent.includes('#${inside}')`,
    "Manager-assigned work absent",
  );
  await click("Complete");
  await click("Confirm completion");
  await until(
    `document.body.textContent.includes('completed.')`,
    "Inside completion failed",
  );
  await click("Sign out");
  await login(fixture.foreign);
  assert.equal((await api(`/employee/orders/${inside}`)).status, 404);
  assert.notEqual(
    (await api(`/employee/orders/${inside}/claim`, "POST", {})).status,
    200,
  );
  checks.push("Actual authenticated cross-station detail and claim denied");
  await click("Sign out");
  await login(fixture.customer);
  stage = "concurrent-claim-order";
  const raceOrder = await newOrder(true);
  await openCheckout();
  await hostedPay(false);
  checks.push(
    "Third actual paid order prepared for concurrent authenticated HTTP claims",
  );
  await writeFile(
    `${output}/browser-live.json`,
    JSON.stringify(
      { checks, delivery, inside, raceOrder, passed: true },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({ browserAcceptance: true, checks: checks.length }),
  );
}
try {
  await run();
} catch (error) {
  // No raw browser exceptions: they can include hosted payment URLs.
  await writeFile(
    `${output}/browser-live.json`,
    JSON.stringify({ checks, passed: false, stage }, null, 2),
  );
  const details = await evaluate(
    `({host:location.hostname,title:document.title,inputs:[...document.querySelectorAll('input')].map(e=>({id:e.id,name:e.name,type:e.type})),frames:document.querySelectorAll('iframe').length,shadowHosts:[...document.querySelectorAll('*')].filter(e=>e.shadowRoot).map(e=>e.tagName),tags:[...new Set([...document.querySelectorAll('body *')].map(e=>e.tagName))]})`,
  ).catch(() => ({}));
  if (stage === "delivery-checkout")
    await screenshot("hosted-load-failure").catch(() => {});
  console.error(
    JSON.stringify({
      browserAcceptance: false,
      stage,
      reason:
        error instanceof Error && !error.message.includes("https:")
          ? error.message
          : "Browser step failed",
      details,
    }),
  );
  process.exitCode = 1;
} finally {
  ws.close();
  await fetch("http://127.0.0.1:9333/json/close/" + target.id);
}
