import { useLocation, useSearchParams } from "react-router-dom";
import PaymentCheckout from "./PaymentCheckout.jsx";
import { useEffect, useRef, useState } from "react";
import { api, query } from "../../api/client.js";
import { useResource } from "../../api/hooks.js";
import { useAuth } from "../auth/AuthProvider.jsx";
import {
  Badge,
  Button,
  Card,
  Field,
  Pagination,
  Resource,
  Table,
  Title,
} from "../../components/ui.jsx";
import { money, humanize } from "../../lib/format.js";
import { paymentView, paymentAttemptLabel } from "../../lib/order-payment.js";
import { employeeTime as localTime } from "../employee/employee.js";
import {
  customerStatuses,
  statusLabel,
  activeOrder,
  mayCancel,
  eventTime,
} from "./tracking.js";
import { useCustomerRefresh } from "./useCustomerRefresh.js";

export default function CustomerOrders() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get("status") || "";
  const page = /^[1-9]\d*$/.test(params.get("page") || "")
    ? Math.min(1000000, Number(params.get("page")))
    : 1;
  const limit = [5, 10, 20].includes(Number(params.get("limit")))
    ? Number(params.get("limit"))
    : 10;
  const update = (key, value) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(key, value);
      else next.delete(key);
      if (key !== "page") next.delete("page");
      return next;
    });
  const setStatus = (value) => update("status", value),
    setPage = (value) => update("page", value),
    setLimit = (value) => update("limit", value);
  const result = useResource(query("/orders/mine", { status, page, limit }), {
    scope: String(user.id),
  });
  useCustomerRefresh(result, { poll: true });
  return (
    <>
      <Title
        title="My Orders"
        description="Your recorded orders, newest first."
      >
        <Button
          to="/order-fuel"
          primary
          hidden={!user.permissions.includes("orders.create")}
        >
          Order Fuel
        </Button>
      </Title>
      <Card title="Order history">
        <div className="filters">
          <Field label="Order status">
            <select
              aria-label="Order status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
              }}
            >
              <option value="">All statuses</option>
              {customerStatuses.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Orders per page">
            <select
              aria-label="Orders per page"
              value={limit}
              onChange={(e) => {
                setLimit(Number(e.target.value));
              }}
            >
              {[5, 10, 20].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Field>
          <Button
            onClick={() => {
              setParams({});
              result.reload();
            }}
          >
            Reset
          </Button>
          <Button onClick={result.reload} disabled={result.loading}>
            Refresh orders
          </Button>
        </div>
        <Resource result={result}>
          {({ orders, pagination }) => (
            <>
              <p>
                {pagination.total} orders · Page {page} of{" "}
                {Math.max(1, pagination.totalPages)}
              </p>
              <Table
                columns={[
                  "Order",
                  "Station",
                  "Type",
                  "Payment method",
                  "Payment status",
                  "Fuel",
                  "Quantity",
                  "Total",
                  "Status",
                  "Created",
                  "Details",
                ]}
                empty={
                  status
                    ? "No orders match this status."
                    : "You have no orders yet. Choose Order Fuel to begin."
                }
                rows={orders.map((order) => ({
                  id: order.id,
                  cells: [
                    <Button
                      to={query(
                        `/orders/${order.id}`,
                        Object.fromEntries(params),
                      )}
                    >
                      #{order.id}
                    </Button>,
                    order.station.name,
                    humanize(order.fulfillmentType || "Unknown"),
                    paymentView(order).method,
                    paymentView(order).status,
                    order.fuelType.name,
                    `${order.orderedVolume} L`,
                    money(order.orderedAmountMinor, order.currency),
                    <Badge>{statusLabel(order.status)}</Badge>,
                    localTime(order.createdAt),
                    <Button
                      to={query(
                        `/orders/${order.id}`,
                        Object.fromEntries(params),
                      )}
                    >
                      View Details
                    </Button>,
                  ],
                }))}
              />
              {!orders.length && !status && (
                <Button
                  to="/order-fuel"
                  hidden={!user.permissions.includes("orders.create")}
                >
                  Order Fuel
                </Button>
              )}
              <Pagination data={pagination} page={page} setPage={setPage} />
            </>
          )}
        </Resource>
      </Card>
    </>
  );
}

export function CustomerOrderDetail({ id, another }) {
  const location = useLocation();
  const historyParams = new URLSearchParams(location.search);
  const historyLink = query(
    "/orders",
    Object.fromEntries(
      ["status", "page", "limit"]
        .filter((key) => historyParams.has(key))
        .map((key) => [key, historyParams.get(key)]),
    ),
  );
  const { user } = useAuth();
  const valid = /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2147483647;
  const detail = useResource(valid ? `/orders/${id}` : null, {
    scope: String(user.id),
  });
  const history = useResource(valid ? `/orders/${id}/events` : null, {
    scope: String(user.id),
  });
  const [confirm, setConfirm] = useState(false),
    [action, setAction] = useState({});
  const pending = useRef(false),
    alive = useRef(true);
  const terminalEvents = useRef("");
  const recordedOrder = useRef(null);
  if (recordedOrder.current?.id !== Number(id)) recordedOrder.current = null;
  if (detail.data?.order) recordedOrder.current = detail.data.order;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const refresh = () => {
    detail.reload();
    history.reload();
  };
  useEffect(() => {
    if (detail.data?.order && !mayCancel(detail.data.order, user))
      setConfirm(false);
  }, [detail.data, user]);
  useEffect(() => {
    const status = detail.data?.order?.status;
    if (
      !["COMPLETED", "CANCELLED"].includes(status) ||
      history.loading ||
      !history.data ||
      terminalEvents.current === status
    )
      return;
    terminalEvents.current = status;
    // Separate read endpoints may straddle the final transaction. Reconcile
    // once without polling terminal orders or inventing missing legacy events.
    if (!history.data.events.some((event) => event.toStatus === status))
      history.reload();
  }, [detail.data, history.loading, history.data, history.reload]);
  useCustomerRefresh(
    { loading: detail.loading || history.loading, reload: refresh },
    {
      poll: true,
      enabled:
        activeOrder(detail.data?.order?.status) && !confirm && !action.pending,
    },
  );
  async function cancel() {
    if (pending.current) return;
    pending.current = true;
    setAction({ pending: true });
    try {
      const data = await api(`/orders/${id}/cancel`, {
        method: "POST",
        body: {},
      });
      if (alive.current) setConfirm(false);
      if (alive.current)
        setAction({ message: `Order #${data.order.id} cancelled.` });
    } catch (error) {
      let reconciled = false;
      const uncertain = !error.status || error.status >= 500;
      if (uncertain) {
        try {
          const data = await api(`/orders/${id}`);
          reconciled = data.order.status === "CANCELLED";
        } catch {
          /* Keep explicit retry available if reconciliation also fails. */
        }
      }
      if (alive.current && reconciled) setConfirm(false);
      if (alive.current)
        setAction(
          reconciled
            ? {
                message:
                  "Cancellation confirmed from the server after response loss.",
              }
            : {
                error:
                  error.status === 409
                    ? "The order changed; cancellation was rejected. Latest order data requested. " +
                      error.message
                    : error.message,
                uncertain,
              },
        );
    } finally {
      pending.current = false;
      if (alive.current) refresh();
    }
  }
  return (
    <>
      <Title
        title="Your order"
        description="Owned order details and recorded progress · Asia/Beirut"
      >
        <Button to={historyLink}>My Orders</Button>
        <Button to="/home">Return to Dashboard</Button>
        {another ? (
          <Button onClick={another}>Start Another Order</Button>
        ) : (
          <Button
            to="/order-fuel"
            hidden={!user.permissions.includes("orders.create")}
          >
            Order Fuel
          </Button>
        )}
      </Title>
      {!valid && <p role="alert">Invalid order number.</p>}
      {action.message && (
        <p role="status" className="notice success">
          {action.message}
        </p>
      )}
      {action.error && (
        <div role="alert" className="notice error">
          <p>{action.error}</p>
          {action.uncertain && (
            <Button disabled={action.pending} onClick={cancel}>
              Retry cancellation
            </Button>
          )}
        </div>
      )}
      {recordedOrder.current && (
        <PaymentCheckout
          key={id}
          canPay={user.permissions.includes("orders.create")}
          loading={
            detail.loading ||
            history.loading ||
            !!detail.error ||
            !!history.error
          }
          order={recordedOrder.current}
          refresh={refresh}
        />
      )}
      <Resource result={detail}>
        {({ order }) => (
          <>
            <Card
              title={`Order #${order.id}`}
              action={<Badge>{statusLabel(order.status)}</Badge>}
            >
              <p role="status" aria-label="Current order status">
                {statusLabel(order.status)}
              </p>
              <dl className="details">
                <div>
                  <dt>Station</dt>
                  <dd>{order.station.name}</dd>
                </div>
                <div>
                  <dt>Order type / delivery</dt>
                  <dd>
                    {humanize(order.fulfillmentType)}{" "}
                    {order.deliveryAddress || ""}
                  </dd>
                </div>
                <div>
                  <dt>Assigned employee</dt>
                  <dd>{order.assignee?.name || "Unassigned"}</dd>
                </div>
                <div>
                  <dt>Payment method</dt>
                  <dd>{paymentView(order).method}</dd>
                </div>
                <div>
                  <dt>Payment status</dt>
                  <dd>{paymentView(order).status}</dd>
                </div>
                <div>
                  <dt>Completed</dt>
                  <dd>{localTime(order.completedAt)}</dd>
                </div>
                <div>
                  <dt>Fuel</dt>
                  <dd>{order.fuelType.name}</dd>
                </div>
                <div>
                  <dt>Requested quantity</dt>
                  <dd>{order.orderedVolume} L</dd>
                </div>
                <div>
                  <dt>Snapshot price per litre</dt>
                  <dd>
                    {order.unitPriceMinor == null
                      ? "Unavailable"
                      : money(order.unitPriceMinor, order.currency)}
                  </dd>
                </div>
                <div>
                  <dt>Total ordered amount</dt>
                  <dd>{money(order.orderedAmountMinor, order.currency)}</dd>
                </div>
                <div>
                  <dt>Pump</dt>
                  <dd>
                    {order.pump ? `Pump ${order.pump.number}` : "Unassigned"}
                  </dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{localTime(order.createdAt)}</dd>
                </div>
                <div>
                  <dt>Allocated</dt>
                  <dd>{localTime(order.claimedAt)}</dd>
                </div>
              </dl>
              {order.status === "IN_PROGRESS" && (
                <p>
                  Allocated for fulfillment. This software state does not prove
                  physical dispensing has started.
                </p>
              )}
              <div className="actions">
                <Button
                  onClick={refresh}
                  disabled={detail.loading || action.pending}
                >
                  Refresh order status
                </Button>
                {mayCancel(order, user) && (
                  <Button
                    disabled={action.pending}
                    onClick={() => setConfirm(true)}
                  >
                    Cancel Order
                  </Button>
                )}
              </div>
              {!mayCancel(order, user) && (
                <p className="muted">
                  {order.status === "CANCELLED"
                    ? "This order is cancelled. No new cancellation is needed."
                    : "Cancellation is available only for authorized, unpaid, unassigned orders awaiting payment confirmation. Paid orders cannot be cancelled here."}
                </p>
              )}
            </Card>
            {confirm && mayCancel(order, user) && (
              <Card title={`Cancel order #${order.id}?`}>
                <p>
                  This ends the unpaid order. No payment or refund is created.
                  If staff has confirmed cash in the meantime, cancellation will
                  be rejected.
                </p>
                <div className="actions">
                  <Button danger pending={action.pending} onClick={cancel}>
                    Confirm cancellation
                  </Button>
                  <Button
                    disabled={action.pending}
                    onClick={() => setConfirm(false)}
                  >
                    Keep order
                  </Button>
                </div>
              </Card>
            )}
            <Card title="Payment attempts">
              <Table
                columns={[
                  "Method",
                  "Payment status",
                  "Recorded amount",
                  "Confirmed",
                ]}
                empty={
                  order.status === "AWAITING_PAYMENT"
                    ? `${paymentView(order).status} — no payment attempt is recorded.`
                    : "No payment confirmation record is available."
                }
                rows={(order.payments || []).map((payment, index) => ({
                  id: index,
                  cells: [
                    humanize(payment.method),
                    paymentAttemptLabel(payment.status),
                    money(payment.amountMinor, payment.currency),
                    localTime(payment.confirmedAt),
                  ],
                }))}
              />
            </Card>
            <Card
              title="Order progress"
              description="Recorded events are shown below, not estimated physical fueling progress."
            >
              <p>
                {order.status === "CANCELLED"
                  ? "Cancelled is a terminal branch; this order will not continue toward completion."
                  : "Lifecycle guide: awaiting payment → pending fulfillment → allocated → completed. This guide does not assert that unrecorded steps occurred."}
              </p>
              <Resource result={history}>
                {({ events }) => (
                  <>
                    <p>
                      Completed: {localTime(eventTime(events, "COMPLETED"))} ·
                      Cancelled: {localTime(eventTime(events, "CANCELLED"))}
                    </p>
                    <Table
                      columns={["Progress", "Recorded time"]}
                      empty="No recorded event history is available."
                      rows={events.map((event) => ({
                        id: event.id,
                        cells: [
                          `${event.fromStatus ? statusLabel(event.fromStatus) : "Order created"} → ${statusLabel(event.toStatus)}`,
                          localTime(event.createdAt),
                        ],
                      }))}
                    />
                  </>
                )}
              </Resource>
            </Card>
          </>
        )}
      </Resource>
    </>
  );
}
