import { useEffect, useRef, useState } from "react";
import { api, query } from "../../api/client.js";
import { useAuth } from "../auth/AuthProvider.jsx";
import {
  Badge,
  Button,
  Card,
  Pagination,
  Resource,
  Table,
  Title,
} from "../../components/ui.jsx";
import { humanize, money } from "../../lib/format.js";
import { fulfillmentLabel, paymentView } from "../../lib/order-payment.js";
import { useEmployeeResource } from "./useEmployeeResource.js";
import { actionMessage, canComplete, employeeTime } from "./employee.js";

function useOrderAction(refresh) {
  const [state, setState] = useState({});
  const pending = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function run(kind, id) {
    if (pending.current) return false;
    pending.current = true;
    setState({ pending: true });
    try {
      const { order } = await api(`/employee/orders/${id}/${kind}`, {
        method: "POST",
        body: {},
      });
      if (alive.current)
        setState({
          order,
          message:
            order.status === "COMPLETED"
              ? `Order #${id} completed.`
              : `Order #${id} claimed. Open My Work to continue.`,
        });
      return true;
    } catch (error) {
      if (alive.current)
        setState({ error: actionMessage(error), retry: { kind, id } });
      return false;
    } finally {
      pending.current = false;
      if (alive.current) refresh();
    }
  }
  return { ...state, run };
}
function OrderFeedback({ action }) {
  return (
    <>
      {action.error && (
        <div role="alert" className="notice error">
          <p>{action.error}</p>
          {action.retry && (
            <Button
              onClick={() => action.run(action.retry.kind, action.retry.id)}
              disabled={action.pending}
            >
              Retry {action.retry.kind} for order #{action.retry.id}
            </Button>
          )}
        </div>
      )}
      {action.order && (
        <Card title="Last order update">
          <p role="status">{action.message}</p>
          <p>
            Status: {fulfillmentLabel(action.order.status)}. Assignment:
            Employee #{action.order.assignedEmployeeId}. Claimed:{" "}
            {employeeTime(action.order.claimedAt)}
          </p>
          <Button to={`/orders/${action.order.id}`}>
            View order #{action.order.id}
          </Button>
          {action.order.status === "COMPLETED" && (
            <p>
              Software order completion recorded. Physical dispensing and
              measured inventory are not verified by this action.
            </p>
          )}
        </Card>
      )}
    </>
  );
}
function ConfirmCompletion({ id, onConfirm, onCancel, pending }) {
  return (
    <Card title={`Complete order #${id}?`}>
      <p>
        Confirm that this assigned task is complete. This records software
        completion, not measured fuel dispensing.
      </p>
      <div className="actions">
        <Button primary disabled={pending} onClick={onConfirm}>
          Confirm completion
        </Button>
        <Button disabled={pending} onClick={onCancel}>
          Cancel completion
        </Button>
      </div>
    </Card>
  );
}
export default function EmployeeOrders() {
  const { user } = useAuth();
  const [tab, setTab] = useState("pending");
  const [pendingPage, setPendingPage] = useState(1),
    [workPage, setWorkPage] = useState(1);
  const [confirm, setConfirm] = useState(null);
  const queue = useEmployeeResource(
    query("/employee/orders", {
      status: "PENDING",
      page: pendingPage,
      limit: 20,
    }),
  );
  const work = useEmployeeResource(
    query("/employee/orders/mine", { page: workPage, limit: 20 }),
  );
  const refresh = () => {
    queue.reload();
    work.reload();
  };
  const action = useOrderAction(refresh);
  const result = tab === "pending" ? queue : work;
  return (
    <>
      <Title
        title="My orders"
        description="Your station queue and your assigned work."
      >
        <Button
          disabled={action.pending || result.loading || !!result.error}
          onClick={refresh}
        >
          Refresh orders
        </Button>
      </Title>
      <div className="actions" aria-label="Order views">
        <Button
          aria-pressed={tab === "pending"}
          onClick={() => setTab("pending")}
        >
          Pending Orders
        </Button>
        <Button aria-pressed={tab === "work"} onClick={() => setTab("work")}>
          My Work
        </Button>
      </div>
      <OrderFeedback action={action} />
      {confirm && (
        <ConfirmCompletion
          id={confirm}
          pending={action.pending || result.loading}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const id = confirm;
            action.run("complete", id).then((succeeded) => {
              if (succeeded) setConfirm(null);
            });
          }}
        />
      )}
      <Card title={tab === "pending" ? "Pending Orders" : "My Work"}>
        <Resource result={result}>
          {(data) => (
            <>
              <p>
                Station #{data.stationId} · {data.pagination.total}{" "}
                {tab === "pending" ? "pending" : "assigned"} orders
              </p>
              <Table
                columns={[
                  "Order",
                  "Fuel",
                  "Quantity",
                  "Amount / payment",
                  "Pump",
                  "Created / assigned",
                  "Status",
                  "Actions",
                ]}
                empty={
                  tab === "pending"
                    ? "No eligible pending orders at your station."
                    : "No assigned in-progress orders. Manager-assigned orders appear here automatically."
                }
                rows={data.orders.map((order) => ({
                  id: order.id,
                  cells: [
                    `#${order.id}`,
                    order.fuelType.name,
                    `${order.orderedVolume} L`,
                    `${money(order.orderedAmountMinor, order.currency)} / ${paymentView(order).method} / ${paymentView(order).status}`,
                    order.deliveryAddress || order.pump?.number || "Unassigned",
                    employeeTime(
                      tab === "work" ? order.claimedAt : order.createdAt,
                    ),
                    <Badge>{fulfillmentLabel(order.status)}</Badge>,
                    <div className="actions">
                      <Button to={`/orders/${order.id}`}>Details</Button>
                      {tab === "pending" &&
                        user.permissions.includes("orders.update") && (
                          <Button
                            primary
                            disabled={
                              action.pending || result.loading || !!result.error
                            }
                            onClick={() => action.run("claim", order.id)}
                          >
                            Claim
                          </Button>
                        )}
                      {tab === "work" && canComplete(order, user) && (
                        <Button
                          primary
                          disabled={
                            action.pending || result.loading || !!result.error
                          }
                          onClick={() => setConfirm(order.id)}
                        >
                          Complete
                        </Button>
                      )}
                    </div>,
                  ],
                }))}
              />
              <Pagination
                data={data.pagination}
                page={tab === "pending" ? pendingPage : workPage}
                setPage={tab === "pending" ? setPendingPage : setWorkPage}
              />
            </>
          )}
        </Resource>
      </Card>
    </>
  );
}
export function EmployeeOrderDetail({ id }) {
  const { user } = useAuth();
  const valid = /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2147483647;
  const result = useEmployeeResource(valid ? `/employee/orders/${id}` : null);
  const action = useOrderAction(result.reload);
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <Title
        title={`Order #${id}`}
        description="Authorized station order details"
      >
        <Button to="/orders">Back to my orders</Button>
      </Title>
      {!valid && <p role="alert">Invalid order number.</p>}
      <OrderFeedback action={action} />
      <Resource result={result}>
        {({ order, stationId }) => (
          <>
            <Card
              title="Order details"
              action={<Badge>{fulfillmentLabel(order.status)}</Badge>}
            >
              <dl className="details">
                <div>
                  <dt>Station</dt>
                  <dd>#{stationId}</dd>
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
                  <dt>Type</dt>
                  <dd>{humanize(order.fulfillmentType)}</dd>
                </div>
                <div>
                  <dt>Contact</dt>
                  <dd>
                    {order.customerName} {order.customerPhone}
                  </dd>
                </div>
                <div>
                  <dt>Instructions / notes</dt>
                  <dd>
                    {order.deliveryInstructions} {order.notes}
                  </dd>
                </div>
                <div>
                  <dt>Pump / delivery</dt>
                  <dd>
                    {order.deliveryAddress ||
                      order.pump?.number ||
                      "Unassigned"}
                  </dd>
                </div>
                <div>
                  <dt>Assigned employee</dt>
                  <dd>
                    {order.assignedEmployeeId
                      ? `Employee #${order.assignedEmployeeId}`
                      : "Unassigned"}
                  </dd>
                </div>
                <div>
                  <dt>Amount</dt>
                  <dd>{money(order.orderedAmountMinor, order.currency)}</dd>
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
                  <dt>Created</dt>
                  <dd>{employeeTime(order.createdAt)}</dd>
                </div>
                <div>
                  <dt>Assigned</dt>
                  <dd>{employeeTime(order.claimedAt)}</dd>
                </div>
                <div>
                  <dt>Completed</dt>
                  <dd>
                    {employeeTime(
                      order.events?.find((e) => e.toStatus === "COMPLETED")
                        ?.createdAt,
                    )}
                  </dd>
                </div>
              </dl>
              <div className="actions">
                <Button
                  disabled={action.pending || result.loading || !!result.error}
                  onClick={result.reload}
                >
                  Refresh detail
                </Button>
                {order.status === "PENDING" &&
                  !order.assignedEmployeeId &&
                  user.permissions.includes("orders.update") && (
                    <Button
                      primary
                      disabled={
                        action.pending || result.loading || !!result.error
                      }
                      onClick={() => action.run("claim", order.id)}
                    >
                      Claim
                    </Button>
                  )}
                {canComplete(order, user) && (
                  <Button
                    primary
                    disabled={
                      action.pending || result.loading || !!result.error
                    }
                    onClick={() => setConfirm(true)}
                  >
                    Complete
                  </Button>
                )}
              </div>
            </Card>
            {confirm && canComplete(order, user) && (
              <ConfirmCompletion
                id={order.id}
                pending={action.pending || result.loading}
                onCancel={() => setConfirm(false)}
                onConfirm={() => {
                  action.run("complete", order.id).then((succeeded) => {
                    if (succeeded) setConfirm(false);
                  });
                }}
              />
            )}
            <Card title="Progress history">
              <Table
                columns={["Event", "Transition", "Actor", "Recorded"]}
                empty="No recorded progress events are available."
                rows={(order.events || []).map((event) => ({
                  id: event.id,
                  cells: [
                    `#${event.id}`,
                    `${event.fromStatus ? fulfillmentLabel(event.fromStatus) : "Created"} → ${fulfillmentLabel(event.toStatus)}`,
                    event.actorUserId
                      ? `${humanize(event.actorType)} #${event.actorUserId}`
                      : "Unavailable",
                    employeeTime(event.createdAt),
                  ],
                }))}
              />
            </Card>
          </>
        )}
      </Resource>
    </>
  );
}
