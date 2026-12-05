import { useState } from "react";
import { api } from "../../api/client.js";
import { useAction } from "../../api/hooks.js";
import { Button, Card, Field, Status } from "../../components/ui.jsx";

export default function PricingPolicy({ fuel, entry, onSaved }) {
  const { policy, currency } = entry;
  const [mode, setMode] = useState(policy.mode),
    [markup, setMarkup] = useState(policy.markupBps ?? ""),
    [series, setSeries] = useState(policy.seriesKey ?? "");
  const [preview, setPreview] = useState(null);
  const action = useAction();
  const input = () => ({
    fuelTypeId: fuel.id,
    currency,
    mode,
    version: policy.version,
    markupBps: markup === "" ? null : Number(markup),
    seriesKey: series || null,
  });
  function change(update) {
    update();
    setPreview(null);
    action.clear();
  }
  return (
    <Card title={`${fuel.name} · ${currency} pricing`}>
      <p>
        Current mode: {policy.mode}. Current selling price:{" "}
        {entry.current
          ? `${entry.current.unitPrice} ${currency} / litre`
          : "Not configured"}
        .
      </p>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          action.run(async () => {
            if (mode === "AUTOMATIC" && !preview)
              throw Error("Preview the automatic price before saving.");
            await api("/fuel-prices/policy", {
              method: "PATCH",
              body: input(),
            });
            onSaved(
              mode === "AUTOMATIC"
                ? "Automatic pricing saved. It applies on the next successful synchronization."
                : "Manual pricing saved. Reference refreshes will preserve selling tariffs.",
            );
          }, "Pricing configuration saved.");
        }}
      >
        <Field label="Management mode">
          <select
            value={mode}
            onChange={(e) => change(() => setMode(e.target.value))}
          >
            <option value="MANUAL">Manual</option>
            <option value="AUTOMATIC" disabled={currency !== "LBP"}>
              Automatic
            </option>
          </select>
        </Field>
        <p className="pricing-explanation">
          Manual: publish tariffs yourself; existing schedules remain valid.
          Automatic: apply the selected reference plus your markup on the next
          successful synchronization. No current tariff changes when this
          configuration is saved.
        </p>
        {currency !== "LBP" && (
          <p>
            Automatic USD pricing is unavailable: the reference feed is LBP per
            litre and no exchange rate is configured.
          </p>
        )}
        {mode === "AUTOMATIC" && (
          <>
            {!fuel.references.some(
              (r) => r.currency === currency && !r.stale,
            ) && (
              <p role="status">
                No compatible, fresh reference series is available. Refresh
                reference prices or keep manual mode.
              </p>
            )}
            <Field label="Reference series">
              <select
                required
                value={series}
                onChange={(e) => change(() => setSeries(e.target.value))}
              >
                <option value="">Select a reference series</option>
                {fuel.references
                  .filter((r) => r.currency === currency)
                  .map((r) => (
                    <option
                      key={r.seriesKey}
                      value={r.seriesKey}
                      disabled={r.stale}
                    >
                      {r.seriesKey} · {r.price} {r.currency}/litre ·{" "}
                      {r.effectiveAt}
                      {r.stale ? " · Stale" : ""}
                    </option>
                  ))}
              </select>
            </Field>
            <Field
              label="Markup (basis points)"
              help="100 basis points = 1%. This difference is not a profit margin."
            >
              <input
                type="number"
                min="0"
                max="100000"
                step="1"
                required
                value={markup}
                onChange={(e) => change(() => setMarkup(e.target.value))}
              />
            </Field>
            <p>
              Rule: reference × (1 + markup ÷ 10,000), rounded half up to a
              whole LBP per litre. Unsupported currencies and units are
              rejected.
            </p>
            <Button
              pending={action.pending}
              disabled={!series || markup === ""}
              onClick={() =>
                action.run(
                  async () =>
                    setPreview(
                      await api("/fuel-prices/policy/preview", {
                        method: "POST",
                        body: input(),
                      }),
                    ),
                  "Preview calculated.",
                )
              }
            >
              Preview automatic price
            </Button>
            {preview && (
              <p role="status">
                Preview: {preview.unitPrice} {preview.currency} / litre. Applies
                on the next successful synchronization.
              </p>
            )}
          </>
        )}
        <div className="actions">
          <Button
            type="submit"
            primary
            pending={action.pending}
            disabled={mode === "AUTOMATIC" && !preview}
          >
            Save pricing configuration
          </Button>
        </div>
      </form>
      <Status action={action} />
    </Card>
  );
}
