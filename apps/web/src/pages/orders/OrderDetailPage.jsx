import { useCustomerRefresh } from "../../features/customer/useCustomerRefresh.js";
import { CustomerOrderDetail } from "../../features/customer/CustomerOrders.jsx";
import { EmployeeOrderDetail } from "../../features/employee/EmployeeOrders.jsx";
import { employeeScope } from "../../features/employee/useEmployeeResource.js";
import { useParams, useLocation } from "react-router-dom";
import { branchPath, has } from "../../app/access.js";
import { useResource, useAction } from "../../api/hooks.js";
import { AssignEmployee } from "../../features/orders/AssignEmployee.jsx";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { BranchWorkspace } from "../../features/stations/BranchWorkspace.jsx";
import { CashConfirmation } from "../../features/orders/CashConfirmation.jsx";
import {
  Badge,
  Button,
  Card,
  Resource,
  Table,
  Title,
  Status,
} from "../../components/ui.jsx";
import { dateTime, humanize, money } from "../../lib/format.js";
import { fulfillmentLabel, paymentView } from "../../lib/order-payment.js";

function OrderDetail({ user, station, id }) {
  const location = useLocation();
  const url = `${branchPath(user, station.id)}/orders/${id}`;
  const valid = /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2147483647;
  const result = useResource(valid ? url : null);
  useCustomerRefresh(result, { poll: true });
  const assignment = useAction();
  return (
    <>
      <Title title={`Order #${id}`} description={station.name}>
        <Button to={"/orders" + location.search}>← Branch orders</Button>
      </Title>
      {!valid && (
        <p className="notice error" role="alert">
          Invalid order number.
        </p>
      )}
      <Status action={assignment} />
      <Resource result={result}>
        {({ order }) => {
          const canConfirmCash =
            user.role === "MANAGER" &&
            has(user, "payments.manage") &&
            station.isActive &&
            order.status === "AWAITING_PAYMENT" &&
            order.paymentMethod !== "CARD" &&
            order.fulfillmentType !== "OUT_OF_STATION" &&
            order.currency &&
            order.orderedAmountMinor > 0;
          return (
            <>
              <Card
                title="Order details"
                action={<Badge>{fulfillmentLabel(order.status)}</Badge>}
              >
                <dl className="details">
                  <div>
                    <dt>Type</dt>
                    <dd>{humanize(order.fulfillmentType)}</dd>
                  </div>
                  <div>
                    <dt>Payment status</dt>
                    <dd>{paymentView(order).status}</dd>
                  </div>
                  <div>
                    <dt>Payment method</dt>
                    <dd>{paymentView(order).method}</dd>
                  </div>
                  <div>
                    <dt>Customer</dt>
                    <dd>
                      {order.customerName || "Customer"} {order.customerPhone}
                    </dd>
                  </div>
                  <div>
                    <dt>Delivery</dt>
                    <dd>
                      {order.deliveryAddress || "In station"}{" "}
                      {order.deliveryInstructions}
                    </dd>
                  </div>
                  <div>
                    <dt>Notes</dt>
                    <dd>{order.notes || "None"}</dd>
                  </div>
                  <div>
                    <dt>Fuel</dt>
                    <dd>{order.fuelType.name}</dd>
                  </div>
                  <div>
                    <dt>Quantity</dt>
                    <dd>{order.orderedVolume} L</dd>
                  </div>
                  <div>
                    <dt>Amount</dt>
                    <dd>{money(order.orderedAmountMinor, order.currency)}</dd>
                  </div>
                  <div>
                    <dt>Pump</dt>
                    <dd>{order.pump?.number ?? "Unassigned"}</dd>
                  </div>
                  <div>
                    <dt>Created</dt>
                    <dd>{dateTime(order.createdAt)}</dd>
                  </div>
                  <div>
                    <dt>Assigned employee</dt>
                    <dd>
                      {order.assignee?.name ||
                        (order.assignedEmployeeId
                          ? `Employee #${order.assignedEmployeeId}`
                          : "Unassigned")}
                    </dd>
                  </div>
                  <div>
                    <dt>Assigned at</dt>
                    <dd>{dateTime(order.assignedAt)}</dd>
                  </div>
                  <div>
                    <dt>Completed by</dt>
                    <dd>
                      {order.completedByEmployeeName ||
                        (order.completedByEmployeeId
                          ? `Employee #${order.completedByEmployeeId} (name unavailable)`
                          : "Unavailable")}
                    </dd>
                  </div>
                  <div>
                    <dt>Completed at</dt>
                    <dd>{dateTime(order.completedAt)}</dd>
                  </div>
                </dl>
                <Button onClick={result.reload}>Refresh order</Button>
              </Card>
              {user.role === "MANAGER" &&
                has(user, "orders.update") &&
                station.isActive &&
                order.canAssign && (
                  <AssignEmployee
                    stationId={station.id}
                    url={url}
                    action={assignment}
                    update={result.reload}
                  />
                )}
              {canConfirmCash && (
                <CashConfirmation
                  stationId={station.id}
                  url={url}
                  order={order}
                  update={result.reload}
                />
              )}
              <Card title="Order activity">
                <Table
                  columns={["Status", "Actor", "Time"]}
                  rows={order.events.map((event) => ({
                    id: event.id,
                    cells: [
                      fulfillmentLabel(event.toStatus),
                      event.actor?.name ||
                        (event.actorUserId
                          ? `User #${event.actorUserId}`
                          : event.actorType),
                      dateTime(event.createdAt),
                    ],
                  }))}
                  empty="No status changes yet."
                />
              </Card>
            </>
          );
        }}
      </Resource>
    </>
  );
}

export default function OrderDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  if (user.role === "CUSTOMER")
    return <CustomerOrderDetail key={`${user.id}:${id}`} id={id} />;
  if (user.role === "EMPLOYEE")
    return <EmployeeOrderDetail key={`${employeeScope(user)}:${id}`} id={id} />;
  return (
    <BranchWorkspace title={`Order #${id}`} returnTo="/orders">
      {(station) => (
        <OrderDetail
          key={`${station.id}:${id}`}
          user={user}
          station={station}
          id={id}
        />
      )}
    </BranchWorkspace>
  );
}
