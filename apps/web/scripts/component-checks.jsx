// Browser-only interaction checks, loaded explicitly by the optional CDP audit.
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Field, Button, Resource } from "../src/components/ui.jsx";
import { useAction } from "../src/api/hooks.js";
export async function runComponentChecks() {
  const checks = [];
  const assert = (condition, label) => {
    if (!condition) throw Error(label);
    checks.push(label);
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const node = document.createElement("div");
  node.setAttribute("data-ui-audit", "");
  document.body.append(node);
  const root = createRoot(node);
  try {
    await act(async () =>
      root.render(
        <Field label="Work email" help="Use a work address.">
          <input type="email" required />
        </Field>,
      ),
    );
    const email = node.querySelector("input");
    await act(async () => email.checkValidity());
    assert(
      email.getAttribute("aria-invalid") === "true" &&
        !!node.querySelector('[role="alert"]'),
      "Native validation is associated and visible",
    );
    const child = () => <input defaultValue="initial" aria-label="Draft" />;
    await act(async () =>
      root.render(<Resource result={{ data: { id: 1 } }}>{child}</Resource>),
    );
    const input = node.querySelector("input");
    input.value = "unsaved draft";
    await act(async () =>
      root.render(
        <Resource result={{ data: { id: 1 }, loading: true }}>
          {child}
        </Resource>,
      ),
    );
    assert(
      node.querySelector("input") === input && input.value === "unsaved draft",
      "Refresh preserves input node and draft",
    );
    await act(async () =>
      root.render(
        <Resource
          result={{
            data: { id: 1 },
            error: new Error("Offline"),
            reload: () => {},
          }}
        >
          {child}
        </Resource>,
      ),
    );
    assert(
      node.querySelector("input") === input &&
        node.textContent.includes("last loaded"),
      "Failed refresh keeps draft and explains stale data",
    );
    let count = 0,
      finish;
    const deferred = new Promise((resolve) => (finish = resolve));
    function Form() {
      const action = useAction();
      return (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            action.run(async () => {
              count++;
              await deferred;
            });
          }}
        >
          <input defaultValue="draft" />
          <Button type="submit" pending={action.pending}>
            Save
          </Button>
        </form>
      );
    }
    await act(async () => root.render(<Form />));
    const form = node.querySelector("form");
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    assert(
      count === 1 && node.querySelector("button").disabled,
      "Pending mutation blocks duplicate submission",
    );
    await act(async () => finish());
    assert(
      node.querySelector("input").value === "draft" &&
        !node.querySelector("button").disabled,
      "Successful mutation restores action availability",
    );
  } finally {
    await act(async () => root.unmount());
    node.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
  return checks;
}
