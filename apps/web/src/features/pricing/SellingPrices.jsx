import {
  reportInstant,
  historicalRangeError,
} from "../../lib/attendance-report.js";
import { useState } from "react";
import { api, query } from "../../api/client.js";
import { useAction, useResource } from "../../api/hooks.js";
import {
  Button,
  DateFields,
  Card,
  Field,
  Pagination,
  Resource,
  Status,
  Table,
} from "../../components/ui.jsx";
import { dateTime } from "../../lib/format.js";

export function SellingPrices({
  fuelTypes,
  editable,
  showHistory = true,
  historyOnly = false,
  onChange = () => {},
  policies = [],
}) {
  const [fuel, setFuel] = useState("");
  const [currency, setCurrency] = useState("");
  const [page, setPage] = useState(1);
  const [range, setRange] = useState({ from: "", to: "" });
  const [editFuel, setEditFuel] = useState(""),
    [editCurrency, setEditCurrency] = useState("USD");
  const blocked = policies.some(
    (p) =>
      p.fuelTypeId === Number(editFuel) &&
      p.currency === editCurrency &&
      p.mode === "AUTOMATIC",
  );
  const rangeError = historicalRangeError(range.from, range.to);
  const history = useResource(
    showHistory && !rangeError
      ? query("/fuel-prices/selling", {
          page,
          fuelTypeId: fuel,
          currency,
          period: historyOnly ? "history" : "all",
          ...range,
        })
      : null,
  );
  const action = useAction();
  const nameFor = (id) =>
    fuelTypes.find((item) => item.id === id)?.name ?? `Fuel #${id}`;
  return (
    <>
      {showHistory && (
        <Card
          title={historyOnly ? "Selling price history" : "Selling tariffs"}
          description="Global prices used by the checkout quote API."
        >
          <div className="filters">
            <Field label="Fuel">
              <select
                value={fuel}
                onChange={(event) => {
                  setFuel(event.target.value);
                  setPage(1);
                }}
              >
                <option value="">All fuels</option>
                {fuelTypes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Currency">
              <select
                value={currency}
                onChange={(event) => {
                  setCurrency(event.target.value);
                  setPage(1);
                }}
              >
                <option value="">All currencies</option>
                <option>USD</option>
                <option>LBP</option>
              </select>
            </Field>
          </div>
          {historyOnly && (
            <div className="filters">
              <DateFields
                historical
                {...range}
                onChange={(key, value) => {
                  setRange((r) => ({ ...r, [key]: value }));
                  setPage(1);
                }}
              />
              <Button
                onClick={() => {
                  setRange({ from: "", to: "" });
                  setPage(1);
                }}
              >
                Reset selling history filters
              </Button>
            </div>
          )}
          {rangeError && <p role="alert">{rangeError}</p>}
          <Resource result={history}>
            {({ prices, pagination }) => (
              <>
                <Table
                  columns={[
                    "Fuel",
                    "Price per liter",
                    "Effective date",
                    "Origin",
                    "Created / actor",
                    "Reference",
                  ]}
                  rows={prices.map((price) => ({
                    id: price.id,
                    cells: [
                      nameFor(price.fuelTypeId),
                      `${price.unitPrice} ${price.currency}`,
                      dateTime(price.effectiveAt),
                      price.origin || "MANUAL",
                      `${dateTime(price.createdAt)} / #${price.createdBy}`,
                      price.referencePriceId
                        ? `#${price.referencePriceId} (policy ${price.policyVersion})`
                        : "Manual",
                    ],
                  }))}
                  empty="No selling tariffs match this view."
                />
                <Pagination data={pagination} page={page} setPage={setPage} />
              </>
            )}
          </Resource>
        </Card>
      )}
      {editable && !!fuelTypes.length && (
        <Card title="Publish selling tariff">
          <form
            className="form-grid"
            onSubmit={(event) => {
              event.preventDefault();
              const element = event.currentTarget;
              const form = Object.fromEntries(new FormData(element));
              action.run(async () => {
                if (blocked)
                  throw new Error(
                    "Switch this fuel and currency to manual mode before publishing a tariff.",
                  );
                const effectiveAt = reportInstant(form.effectiveAt);
                if (!effectiveAt)
                  throw new Error(
                    "Please enter a valid Asia/Beirut date and time.",
                  );
                await api("/fuel-prices/selling", {
                  method: "POST",
                  body: {
                    fuelTypeId: Number(form.fuelTypeId),
                    currency: form.currency,
                    unitPrice: form.unitPrice.trim(),
                    effectiveAt,
                  },
                });
                element.reset();
                history.reload();
                onChange();
              }, "Selling tariff published.");
            }}
          >
            <Field label="Fuel type">
              <select
                name="fuelTypeId"
                required
                value={editFuel}
                onChange={(e) => setEditFuel(e.target.value)}
              >
                <option value="">Select fuel</option>
                {fuelTypes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Currency">
              <select
                name="currency"
                value={editCurrency}
                onChange={(e) => setEditCurrency(e.target.value)}
              >
                <option>USD</option>
                <option>LBP</option>
              </select>
            </Field>
            <Field label="Unit price per liter">
              <input
                name="unitPrice"
                inputMode="decimal"
                pattern="[0-9]+([.][0-9]+)?"
                maxLength={20}
                required
              />
            </Field>
            <Field label="Effective date and time (Beirut)">
              <input name="effectiveAt" type="datetime-local" required />
            </Field>
            <div className="actions">
              <Button
                type="submit"
                primary
                pending={action.pending}
                disabled={blocked}
              >
                Publish price
              </Button>
            </div>
          </form>
          {blocked && (
            <p role="status">
              Switch this fuel and currency to manual mode before publishing a
              tariff.
            </p>
          )}
          <Status action={action} />
        </Card>
      )}
    </>
  );
}
