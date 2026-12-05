import { useState } from "react";
import { api, query } from "../../api/client.js";
import { useAction, useResource } from "../../api/hooks.js";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { has } from "../../app/access.js";
import {
  Badge,
  Button,
  Card,
  DateFields,
  Pagination,
  Resource,
  Status,
  Table,
  Title,
} from "../../components/ui.jsx";
import { dateTime } from "../../lib/format.js";
import { historicalRangeError } from "../../lib/attendance-report.js";
import { SellingPrices } from "../../features/pricing/SellingPrices.jsx";
import PricingPolicy from "../../features/pricing/PricingPolicy.jsx";

export default function FuelPricesPage() {
  const { user } = useAuth(),
    editable = has(user, "pricing.update");
  const [tab, setTab] = useState("current"),
    [page, setPage] = useState(1),
    [range, setRange] = useState({ from: "", to: "" }),
    [saved, setSaved] = useState("");
  const overview = useResource("/fuel-prices/overview");
  const error = historicalRangeError(range.from, range.to);
  const history = useResource(
    tab === "history" && !error
      ? query("/fuel-prices/history", { page, ...range })
      : null,
  );
  const action = useAction();
  const refresh = () => {
    overview.reload();
    if (tab === "history") history.reload();
  };
  return (
    <>
      <Title
        title="Fuel prices"
        description="Current operational prices, pricing configuration and immutable history."
      >
        <Button onClick={refresh}>Refresh view</Button>
        {editable && (
          <Button
            pending={action.pending}
            onClick={() =>
              action.run(async () => {
                await api("/fuel-prices/refresh", { method: "POST", body: {} });
                refresh();
              }, "Reference prices synchronized. Review current selling prices and synchronization status.")
            }
          >
            Refresh reference prices
          </Button>
        )}
      </Title>
      <div className="actions filters" aria-label="Pricing views">
        {[
          ["current", "Current prices"],
          ["configuration", "Pricing configuration"],
          ["history", "Price history"],
        ].map(([key, label]) => (
          <Button
            key={key}
            primary={tab === key}
            aria-pressed={tab === key}
            onClick={() => {
              setTab(key);
              setPage(1);
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      <Status action={action} />
      {saved && (
        <p role="status" className="notice">
          {saved}
        </p>
      )}
      <Resource result={overview}>
        {({ fuels, sync, backgroundSyncEnabled }) => (
          <>
            <Card title="Synchronization status">
              <p>
                Last successful reference synchronization:{" "}
                {dateTime(sync.lastSucceededAt)} (Asia/Beirut)
              </p>
              <p>
                Status: {sync.status} · Last attempt:{" "}
                {dateTime(sync.lastAttemptAt)}
              </p>
              <p>
                {backgroundSyncEnabled
                  ? "Background checks every five minutes; one provider refresh per hour across application instances."
                  : "Background synchronization is disabled or the reference provider is not configured."}{" "}
                Manual mode preserves selling tariffs.
              </p>
            </Card>
            {tab === "current" &&
              fuels.map((fuel) => (
                <Card key={fuel.id} title={fuel.name}>
                  {fuel.references.length ? (
                    <>
                      <p>
                        Latest retrieved reference: {fuel.references[0].price}{" "}
                        {fuel.references[0].currency} / litre · Source:{" "}
                        {fuel.references[0].provider} · Observation:{" "}
                        {fuel.references[0].effectiveAt} · Retrieved:{" "}
                        {dateTime(fuel.references[0].lastSeenAt)}
                      </p>
                      <Badge>
                        {fuel.references[0].stale
                          ? "Stale reference"
                          : "Current reference"}
                      </Badge>
                    </>
                  ) : (
                    <p className="empty">
                      No valid reference price is stored for this fuel.
                    </p>
                  )}
                  <Table
                    columns={[
                      "Currency / unit",
                      "Currently effective selling price",
                      "Effective (Beirut)",
                      "Mode / selected reference",
                    ]}
                    rows={fuel.currencies.map((entry) => ({
                      id: entry.currency,
                      cells: [
                        `${entry.currency} / litre`,
                        entry.current?.unitPrice ?? "Not configured",
                        dateTime(entry.current?.effectiveAt),
                        `${entry.policy.mode}${entry.policy.seriesKey ? ` ? ${entry.policy.seriesKey}` : ""}`,
                      ],
                    }))}
                  />
                  {fuel.currencies.some((e) => e.scheduled) && (
                    <>
                      <h3>Next scheduled tariffs</h3>
                      {fuel.currencies
                        .filter((e) => e.scheduled)
                        .map((e) => (
                          <p key={e.currency}>
                            {e.scheduled.unitPrice} {e.currency} / litre
                            effective {dateTime(e.scheduled.effectiveAt)}. This
                            is a future price.
                          </p>
                        ))}
                    </>
                  )}
                  {fuel.currencies
                    .filter((e) => e.policy.lastReferenceId)
                    .map((e) => (
                      <p key={e.currency}>
                        Last successfully applied reference for {e.currency}: #
                        {e.policy.lastReferenceId} · observation{" "}
                        {String(e.policy.lastReferenceAt).slice(0, 10)}.
                      </p>
                    ))}
                </Card>
              ))}
            {tab === "configuration" && (
              <>
                {editable ? (
                  fuels.flatMap((fuel) =>
                    fuel.currencies.map((entry) => (
                      <PricingPolicy
                        key={`${fuel.id}-${entry.currency}-${entry.policy.version}`}
                        fuel={fuel}
                        entry={entry}
                        onSaved={(message) => {
                          setSaved(message);
                          overview.reload();
                        }}
                      />
                    )),
                  )
                ) : (
                  <p>Pricing configuration is read only for this account.</p>
                )}
                <SellingPrices
                  fuelTypes={fuels}
                  editable={editable}
                  showHistory={false}
                  onChange={refresh}
                  policies={fuels.flatMap((f) =>
                    f.currencies.map((e) => e.policy),
                  )}
                />
              </>
            )}
            {tab === "history" && (
              <>
                <SellingPrices fuelTypes={fuels} editable={false} historyOnly />
                <Card title="Reference price history">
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
                      Reset history filters
                    </Button>
                  </div>
                  {error && <p role="alert">{error}</p>}
                  <Resource result={history}>
                    {({ prices, pagination }) => (
                      <>
                        <Table
                          columns={[
                            "Fuel",
                            "Reference price / litre",
                            "Observation date",
                            "Source",
                            "Last retrieved",
                          ]}
                          rows={prices.map((price) => ({
                            id: price.id,
                            cells: [
                              price.fuelCode,
                              `${price.price} ${price.currency}`,
                              price.effectiveAt,
                              price.provider,
                              dateTime(price.lastSeenAt),
                            ],
                          }))}
                          empty="No reference prices match this period."
                        />
                        <Pagination
                          data={pagination}
                          page={page}
                          setPage={setPage}
                        />
                      </>
                    )}
                  </Resource>
                </Card>
              </>
            )}
          </>
        )}
      </Resource>
    </>
  );
}
