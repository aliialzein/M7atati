import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client.js";
import { Button } from "../../components/ui.jsx";

import { paymentConfirmed } from "./checkout.js";

export default function PaymentCheckout({ order, refresh, loading = false }) {
  const [params] = useSearchParams();
  const [state, setState] = useState({});
  const busy = useRef(false),
    latest = useRef(refresh);
  latest.current = () => {
    if (!loading) refresh();
  };
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const confirmed = paymentConfirmed(order);
  const returning = params.get("checkout") === "return";
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (!returning || confirmed) return;
    setTimedOut(false);
    const interval = setInterval(() => latest.current(), 3000);
    const timeout = setTimeout(() => {
      clearInterval(interval);
      setTimedOut(true);
    }, 120000);
    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [order.id, returning, confirmed]);
  async function pay() {
    if (busy.current) return;
    busy.current = true;
    setState({ pending: true });
    try {
      const result = await api(`/orders/${order.id}/checkout-session`, {
        method: "POST",
        body: {},
      });
      if (!alive.current) return;
      if (result.url) {
        const url = new URL(result.url);
        if (url.protocol !== "https:" || url.hostname !== "checkout.stripe.com")
          throw new Error("Invalid Checkout URL");
        window.location.assign(url.href);
      } else {
        setState({
          message: "Payment is processing. Waiting for backend confirmation.",
        });
        latest.current();
      }
    } catch (error) {
      if (!alive.current) return;
      setState({
        error:
          error.status === 503
            ? "Stripe sandbox is unavailable. Check configuration or retry this order shortly."
            : error.message,
      });
      latest.current();
    } finally {
      busy.current = false;
      if (alive.current) setState((s) => ({ ...s, pending: false }));
    }
  }
  return (
    <div className="notice">
      <p>Stripe sandbox — no real money will be charged.</p>
      {confirmed ? (
        <p role="status">Payment confirmed by the backend.</p>
      ) : (
        <>
          {returning && (
            <p role="status">
              {timedOut
                ? "Confirmation is taking longer than expected. Refresh the order to check again."
                : "Payment processing: waiting for the signed payment confirmation."}
            </p>
          )}
          {params.get("checkout") === "cancel" && (
            <p>
              Checkout was closed. Your order remains available for payment.
            </p>
          )}
          {order.status === "AWAITING_PAYMENT" && order.currency === "USD" && (
            <Button primary disabled={state.pending} onClick={pay}>
              {state.pending ? "Opening Stripe…" : "Pay / retry with Stripe"}
            </Button>
          )}
        </>
      )}
      {state.error && <p role="alert">{state.error}</p>}
      {state.message && <p role="status">{state.message}</p>}
    </div>
  );
}
