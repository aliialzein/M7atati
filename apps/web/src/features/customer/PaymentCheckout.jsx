import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client.js";
import { Button } from "../../components/ui.jsx";

import { checkoutResult } from "./checkout.js";
import { paymentView } from "../../lib/order-payment.js";

export default function PaymentCheckout({
  order,
  refresh,
  loading = false,
  canPay = false,
}) {
  const [params] = useSearchParams();
  const [state, setState] = useState({});
  const [verification, setVerification] = useState({});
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
  const payment = paymentView(order);
  const confirmed = payment.state === "paid";
  const underReview =
    !confirmed &&
    (payment.state === "review" || state.review || verification.review);
  const providerProcessing =
    !confirmed &&
    !underReview &&
    (payment.state === "processing" ||
      state.processing ||
      verification.processing);
  const returning = params.get("checkout") === "return";
  const [timedOut, setTimedOut] = useState(false);
  const checkingReturn =
    returning &&
    !timedOut &&
    !confirmed &&
    !underReview &&
    ["pay", "retry", "continue"].includes(payment.state);
  const processing = providerProcessing || checkingReturn;
  useEffect(() => {
    if (
      (!returning && !providerProcessing) ||
      confirmed ||
      underReview ||
      payment.state === "cash"
    )
      return;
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
  }, [
    order.id,
    returning,
    confirmed,
    providerProcessing,
    underReview,
    payment.state === "cash",
  ]);
  useEffect(() => {
    // A new authoritative eligibility snapshot can clear a local checkout
    // outcome after reconciliation; a confirmation always wins over stale errors.
    setState((current) => ({
      ...current,
      ...(confirmed
        ? {
            error: null,
            review: false,
            reviewReason: null,
            processing: false,
            message: null,
          }
        : {}),
      ...(order.paymentEligibility?.canCheckout === true
        ? {
            review: false,
            reviewReason: null,
            processing: false,
            message: null,
          }
        : {}),
    }));
  }, [order.paymentEligibility, confirmed]);
  const verificationBusy = useRef(false);
  async function verifyPayment() {
    if (verificationBusy.current || busy.current || confirmed) return;
    verificationBusy.current = true;
    setVerification({ pending: true });
    try {
      const result = await api(`/orders/${order.id}/payment/reconcile`, {
        method: "POST",
        body: {},
      });
      if (alive.current) {
        setVerification({
          processing: result.processing,
          review: result.review,
        });
        latest.current();
      }
    } catch {
      if (alive.current)
        setVerification({
          error:
            "Payment confirmation is pending. Your order is saved; safely refresh its payment status.",
        });
    } finally {
      verificationBusy.current = false;
      if (alive.current) setVerification((v) => ({ ...v, pending: false }));
    }
  }
  useEffect(() => {
    // New return links opt into automatic verification. Legacy links retain the
    // explicit safe verification action; no session ID is trusted or submitted.
    if (
      !returning ||
      !params.get("session_id") ||
      confirmed ||
      payment.method !== "Online (Stripe)"
    )
      return;
    let attempts = 0;
    const run = () => {
      if (attempts++ < 8) verifyPayment();
    };
    run();
    const timer = setInterval(run, 15000);
    const timeout = setTimeout(() => clearInterval(timer), 120000);
    return () => {
      clearInterval(timer);
      clearTimeout(timeout);
    };
  }, [order.id, returning, params.get("session_id"), confirmed]);
  async function pay() {
    if (
      busy.current ||
      verificationBusy.current ||
      verification.error ||
      verification.processing ||
      loading ||
      confirmed ||
      !canPay ||
      !payment.canCheckout ||
      underReview ||
      processing
    )
      return;
    busy.current = true;
    setState({ pending: true });
    try {
      const result = await api(`/orders/${order.id}/checkout-session`, {
        method: "POST",
        body: {},
      });
      if (!alive.current) return;
      const outcome = checkoutResult(result);
      if (typeof outcome === "string") {
        window.location.assign(outcome);
      } else if (outcome?.review) {
        setState({ review: true, reviewReason: outcome.reason });
        latest.current();
      } else {
        setState({
          processing: true,
        });
        latest.current();
      }
    } catch (error) {
      if (!alive.current) return;
      setState({
        error:
          error.status === 503
            ? "Card payment is currently unavailable. Your order is saved; retry payment on this order shortly."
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
      <p>Payment method: {payment.method}</p>
      {payment.method === "Online (Stripe)" && (
        <p>Stripe sandbox — no real money will be charged.</p>
      )}
      {confirmed ? (
        <p role="status">
          Payment confirmed.
          {order.status === "PENDING"
            ? " Your order is awaiting fulfillment."
            : ""}
        </p>
      ) : (
        <>
          {underReview ? (
            <p role="status">
              Payment under review.{" "}
              {state.reviewReason ||
                payment.reason ||
                "Your saved order must be reconciled before another checkout can open."}{" "}
              Your order is saved.
            </p>
          ) : processing ? (
            <p role="status">
              {timedOut
                ? "Confirmation is taking longer than expected. Refresh the order to check again."
                : checkingReturn
                  ? "Verifying your payment..."
                  : "Payment processing: waiting for the signed payment confirmation."}
            </p>
          ) : (
            <p role="status">{payment.status}</p>
          )}
          {returning && !underReview && !processing && (
            <p>
              Checkout return received. Payment is confirmed only from backend
              records.
            </p>
          )}
          {!underReview &&
            !processing &&
            params.get("checkout") === "cancel" && (
              <p>
                Checkout was closed. Your order is saved; its current payment
                eligibility is shown here.
              </p>
            )}
          {payment.method === "Online (Stripe)" && (
            <>
              <Button pending={verification.pending} onClick={verifyPayment}>
                Verify payment status
              </Button>
              {verification.pending && (
                <p role="status">Verifying your payment...</p>
              )}
              {verification.error && <p role="alert">{verification.error}</p>}
            </>
          )}
          {canPay &&
            payment.canCheckout &&
            !underReview &&
            !processing &&
            !verification.error &&
            !verification.pending &&
            !verification.processing && (
              <Button
                primary
                pending={state.pending}
                disabled={loading}
                onClick={pay}
              >
                {state.pending ? "Opening Stripe…" : payment.action}
              </Button>
            )}
        </>
      )}
      {state.error && !underReview && !confirmed && (
        <p role="alert">{state.error}</p>
      )}
      {state.message && <p role="status">{state.message}</p>}
    </div>
  );
}
