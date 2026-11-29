import { CustomerOrderDetail } from "./CustomerOrders.jsx";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client.js";
import { useResource } from "../../api/hooks.js";
import { useAuth } from "../auth/AuthProvider.jsx";
import {
  Badge,
  Button,
  Card,
  Field,
  Resource,
  Title,
} from "../../components/ui.jsx";
import { humanize, money } from "../../lib/format.js";
import { employeeTime as localTime } from "../employee/employee.js";
import {
  currencies,
  quantityError,
  quoteExpired,
  creationAttempt,
  pendingAttempt,
  clearAttempt,
} from "./checkout.js";

export default function OrderFuel() {
  const { user } = useAuth();
  const paymentAvailability = useResource("/payments/availability", {
    publicRead: true,
  });
  const [params, setParams] = useSearchParams();
  const stations = useResource("/stations/picker", {
    publicRead: true,
    scope: String(user.id),
  });
  const fuels = useResource("/fuel-types", {
    publicRead: true,
    scope: String(user.id),
  });
  const [input, setInput] = useState({
    stationId: "",
    fuelTypeId: "",
    currency: "USD",
    inputMode: "LITERS",
    value: "",
  });
  const [quote, setQuote] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(() => !!pendingAttempt(user.id));
  const [now, setNow] = useState(Date.now);
  const busy = useRef(false),
    revision = useRef(0),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!quote) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [quote]);
  function update(key, value) {
    revision.current++;
    setInput((current) => ({
      ...current,
      [key]: value,
      ...(key === "stationId" ? { fuelTypeId: "", value: "" } : {}),
    }));
    setQuote(null);
    setError("");
  }
  async function requestQuote(event) {
    event.preventDefault();
    if (busy.current || uncertain) return;
    const invalid = quantityError(input);
    setError(invalid);
    if (invalid) return;
    const version = revision.current;
    busy.current = true;
    setPending(true);
    setQuote(null);
    try {
      const data = await api("/orders/quotes", {
        method: "POST",
        body: {
          ...input,
          stationId: Number(input.stationId),
          fuelTypeId: Number(input.fuelTypeId),
          fulfillmentType: "IN_STATION",
        },
      });
      if (alive.current && version === revision.current) {
        setQuote(data.quote);
        setNow(Date.now());
      }
    } catch (e) {
      if (alive.current && version === revision.current) {
        setError(e.message);
        stations.reload();
      }
    } finally {
      busy.current = false;
      if (alive.current) setPending(false);
    }
  }
  async function confirm(retry = false) {
    if (busy.current) return;
    if (!retry && quoteExpired(quote)) {
      setError(
        "This quotation has expired. Request and review a new quotation.",
      );
      return;
    }
    const attempt = retry
      ? pendingAttempt(user.id)
      : creationAttempt(user.id, quote);
    if (!attempt) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const data = await api("/orders", {
        method: "POST",
        body: attempt.payload,
      });
      clearAttempt(user.id);
      if (alive.current) {
        setUncertain(false);
        setQuote(null);
        setParams({ order: String(data.order.id) });
      }
    } catch (e) {
      const unknown = !e.status || e.status >= 500 || e.status === 401;
      if (!unknown) clearAttempt(user.id);
      if (alive.current) {
        setUncertain(unknown);
        setError(
          unknown
            ? "The order outcome is uncertain. Retry the original request before starting another order. " +
                e.message
            : e.message,
        );
        if (!unknown) {
          setQuote(null);
          stations.reload();
        }
      }
    } finally {
      busy.current = false;
      if (alive.current) setPending(false);
    }
  }
  if (params.get("order"))
    return (
      <CustomerOrderDetail
        key={`${user.id}:${params.get("order")}`}
        id={params.get("order")}
        another={() => {
          setParams({});
          setQuote(null);
          setInput({
            stationId: "",
            fuelTypeId: "",
            currency: "USD",
            inputMode: "LITERS",
            value: "",
          });
        }}
      />
    );
  return (
    <>
      <Title
        title="Order Fuel"
        description="An in-station order with a reviewed selling-price quotation and cash confirmed by staff."
      />
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {uncertain && (
        <Card title="Recover previous order request">
          <p>
            Retry uses the original quotation and idempotency key, including
            after quotation expiry if creation already succeeded. No new order
            request is started.
          </p>
          <Button primary disabled={pending} onClick={() => confirm(true)}>
            Retry original order
          </Button>
        </Card>
      )}
      <Card title="Choose your fuel">
        {paymentAvailability.data?.card.available === false && (
          <p className="muted">
            Payment method: Cash. Card payments are currently unavailable.
          </p>
        )}
        <Resource result={stations}>
          {({ stations: options }) =>
            !options.length ? (
              <p className="empty">No active stations are available.</p>
            ) : (
              <Resource result={fuels}>
                {({ fuelTypes }) =>
                  !fuelTypes.length ? (
                    <p className="empty">No fuel types are available.</p>
                  ) : (
                    <form
                      className="form-grid"
                      onSubmit={requestQuote}
                      noValidate
                    >
                      <Field label="Station">
                        <select
                          aria-label="Station"
                          disabled={uncertain || (pending && !!quote)}
                          value={input.stationId}
                          onChange={(e) => update("stationId", e.target.value)}
                        >
                          <option value="">Select station</option>
                          {options.map((station) => (
                            <option key={station.id} value={station.id}>
                              {station.name}
                              {station.address ? ` — ${station.address}` : ""}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Fuel type">
                        <select
                          aria-label="Fuel type"
                          disabled={
                            !input.stationId ||
                            uncertain ||
                            (pending && !!quote)
                          }
                          value={input.fuelTypeId}
                          onChange={(e) => update("fuelTypeId", e.target.value)}
                        >
                          <option value="">Select fuel</option>
                          {fuelTypes.map((fuel) => (
                            <option key={fuel.id} value={fuel.id}>
                              {fuel.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Currency">
                        <select
                          aria-label="Currency"
                          disabled={uncertain || (pending && !!quote)}
                          value={input.currency}
                          onChange={(e) => update("currency", e.target.value)}
                        >
                          {currencies.map((c) => (
                            <option key={c}>{c}</option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Order by">
                        <select
                          aria-label="Order by"
                          disabled={uncertain || (pending && !!quote)}
                          value={input.inputMode}
                          onChange={(e) => update("inputMode", e.target.value)}
                        >
                          <option value="LITERS">Litres</option>
                          <option value="AMOUNT">Amount</option>
                        </select>
                      </Field>
                      <Field
                        label={
                          input.inputMode === "LITERS"
                            ? "Quantity (litres)"
                            : `Amount (${input.currency})`
                        }
                      >
                        <input
                          aria-label="Requested value"
                          inputMode="decimal"
                          value={input.value}
                          maxLength={32}
                          disabled={uncertain || (pending && !!quote)}
                          onChange={(e) => update("value", e.target.value)}
                        />
                      </Field>
                      <Button
                        primary
                        type="submit"
                        disabled={pending || uncertain}
                      >
                        {pending ? "Please wait…" : "Request quotation"}
                      </Button>
                    </form>
                  )
                }
              </Resource>
            )
          }
        </Resource>
        <p className="muted">
          Fuel catalog and selling tariffs are provided by the server. Station
          staff chooses an available pump when confirming cash. No pump is
          reserved at checkout.
        </p>
      </Card>
      {quote && !uncertain && (
        <Card title="Review quotation">
          <dl className="details">
            <div>
              <dt>Station</dt>
              <dd>
                {
                  stations.data?.stations.find((s) => s.id === quote.stationId)
                    ?.name
                }
              </dd>
            </div>
            <div>
              <dt>Fuel</dt>
              <dd>
                {
                  fuels.data?.fuelTypes.find((f) => f.id === quote.fuelTypeId)
                    ?.name
                }
              </dd>
            </div>
            <div>
              <dt>Quantity</dt>
              <dd>{quote.quantity} L</dd>
            </div>
            <div>
              <dt>Selling price per litre</dt>
              <dd>
                {quote.unitPrice} {quote.currency}
              </dd>
            </div>
            <div>
              <dt>Quoted total</dt>
              <dd>
                {quote.total} {quote.currency}
              </dd>
            </div>
            <div>
              <dt>Expires</dt>
              <dd>{localTime(quote.expiresAt)}</dd>
            </div>
            <div>
              <dt>Payment</dt>
              <dd>Cash — awaiting staff confirmation after order creation</dd>
            </div>
          </dl>
          {quoteExpired(quote, now) && (
            <p role="alert">
              This quotation has expired. Request and review a new quotation.
            </p>
          )}
          <Button
            primary
            disabled={pending || quoteExpired(quote, now)}
            onClick={() => confirm(false)}
          >
            Confirm Order
          </Button>
        </Card>
      )}
    </>
  );
}
