import { useState } from "react";
import { useResource, useAction } from "../../api/hooks.js";
import { useAuth } from "../auth/AuthProvider.jsx";
import { useCustomerRefresh } from "../customer/useCustomerRefresh.js";
import {
  Button,
  Card,
  Resource,
  Status,
  Table,
  Title,
} from "../../components/ui.jsx";
import { AssignEmployee } from "../orders/AssignEmployee.jsx";
import { dateTime, money } from "../../lib/format.js";
function capturedMoney(value, currency) {
  if (value == null || !currency) return "Unavailable";
  const amount = BigInt(value);
  return currency === "USD"
    ? `USD ${(amount / 100n).toLocaleString("en")}.${(amount % 100n).toString().padStart(2, "0")}`
    : `${currency} ${amount.toLocaleString("en")}`;
}
export default function OperationalDashboard({ station }) {
  const { user } = useAuth(),
    result = useResource(`/manager/stations/${station.id}/dashboard`, {
      scope: String(user.id),
      keepPreviousData: true,
    }),
    action = useAction(),
    [selected, setSelected] = useState(null);
  useCustomerRefresh(result, { poll: true, intervalMs: 60000 });
  const orderTable = (rows, assign = false) => (
    <Table
      columns={[
        "Order",
        "Status",
        "Amount",
        "Employee",
        ...(assign ? ["Action"] : []),
      ]}
      empty="No orders in this queue."
      rows={rows.map((o) => ({
        id: o.id,
        cells: [
          <Button to={`/orders/${o.id}`}>#{o.id}</Button>,
          o.status,
          money(o.orderedAmountMinor, o.currency),
          o.assignedEmployeeId ? `#${o.assignedEmployeeId}` : "Unassigned",
          ...(assign
            ? [
                result.data?.station.isActive &&
                !result.loading &&
                user.permissions.includes("orders.update") ? (
                  <Button onClick={() => setSelected(o.id)}>
                    Assign #{o.id}
                  </Button>
                ) : (
                  "Read only"
                ),
              ]
            : []),
        ],
      }))}
    />
  );
  return (
    <>
      <Title title="Station operations" description={station.name}>
        <Button onClick={result.reload} disabled={result.loading}>
          Refresh dashboard
        </Button>
      </Title>
      <Status action={action} />
      {result.loading && result.data && (
        <p role="status">Refreshing operational data…</p>
      )}
      {result.error && result.data && (
        <p role="alert">
          Refresh failed. Displayed data may be stale. {result.error.message}
        </p>
      )}
      <Resource result={result}>
        {(d) => (
          <>
            <p>
              Updated {dateTime(d.generatedAt)} · Business day {d.today}{" "}
              (Asia/Beirut). Live queues cover all dates; financial totals cover
              today.
            </p>
            {!d.station.isActive && (
              <p className="notice">
                Station inactive. Historical information remains visible;
                operational assignment is disabled.
              </p>
            )}
            <Card title="Order operations">
              <div className="metric-grid">
                {Object.entries({
                  "Received today": d.orders.receivedToday,
                  "Awaiting payment": d.orders.awaitingPayment,
                  "Eligible pending": d.orders.eligiblePending,
                  "Unassigned eligible": d.orders.unassigned,
                  "Assigned pending": d.orders.assignedPending,
                  "In progress": d.orders.inProgress,
                  "Completed history": d.orders.completed,
                  "Cancelled history": d.orders.cancelled,
                }).map(([label, value]) => (
                  <div key={label}>
                    <span>{label}</span>
                    <strong>{value}</strong>
                  </div>
                ))}
              </div>
              <p className="muted">
                Pending totals require confirmed payment. Assigned pending and
                unassigned eligible partition eligible pending; in-progress
                orders are separate.
              </p>
            </Card>
            <Card title="Workforce">
              <div className="metric-grid">
                {Object.entries(d.workforce).map(([label, value]) => (
                  <div key={label}>
                    <span>
                      {
                        {
                          activeEmployees: "Active employees",
                          scheduledToday: "Scheduled today",
                          checkedIn: "Currently checked in",
                          checkedOutToday: "Recorded checkouts today",
                          assignedToOrders: "Assigned to active orders",
                        }[label]
                      }
                    </span>
                    <strong>{value}</strong>
                  </div>
                ))}
              </div>
              <p className="muted">
                Attendance does not imply availability or productivity.
                Checked-out today counts employees with a recorded checkout
                today and no open attendance.
              </p>
              <Button to="/attendance">View attendance</Button>
              <Button to="/shifts">View weekly schedule</Button>
            </Card>
            <Card title="Confirmed payments today">
              <Table
                columns={["Currency", "Method", "Captured total", "Payments"]}
                empty="No confirmed payments today."
                rows={d.financial.confirmedToday.map((p) => ({
                  id: p.currency + p.method,
                  cells: [
                    p.currency,
                    p.method,
                    capturedMoney(p.totalMinor, p.currency),
                    p.count,
                  ],
                }))}
              />
              <p className="muted">
                Captured payments are separate from completed fulfillment.
                Currencies are never combined.
              </p>
              <Table
                columns={["Currency", "Completed order value"]}
                empty="No completed-order value recorded today."
                rows={d.financial.completedValueToday.map((p) => ({
                  id: p.currency,
                  cells: [p.currency, capturedMoney(p.totalMinor, p.currency)],
                }))}
              />
            </Card>
            <Card title="Awaiting assignment">
              {orderTable(d.pendingOrders, true)}
              <Button to="/orders?status=PENDING&unassigned=true">
                View pending orders
              </Button>
            </Card>
            {selected && (
              <>
                <AssignEmployee
                  stationId={station.id}
                  url={`/manager/stations/${station.id}/orders/${selected}`}
                  action={action}
                  update={() => {
                    setSelected(null);
                    result.reload();
                  }}
                />
                <Button onClick={() => setSelected(null)}>
                  Close assignment
                </Button>
              </>
            )}
            <Card title="In-progress orders">{orderTable(d.inProgress)}</Card>
            <Card title="Recent completed orders">
              {orderTable(d.recentCompleted)}
              <Button to="/orders?status=COMPLETED">Completed history</Button>
            </Card>
            <Card title="Today's scheduled workforce (up to 20 shifts)">
              <Table
                columns={["Employee", "Starts", "Ends", "Attendance"]}
                empty="No shifts scheduled today."
                rows={d.todayShifts.map((s) => ({
                  id: s.id,
                  cells: [
                    s.employee.name,
                    dateTime(s.startsAt),
                    dateTime(s.endsAt),
                    s.checkedIn ? "Checked in" : "Not currently checked in",
                  ],
                }))}
              />
            </Card>
            <Card title="Upcoming shifts (next five)">
              <Table
                columns={["Employee", "Starts", "Ends"]}
                empty="No upcoming shifts."
                rows={d.upcomingShifts.map((s) => ({
                  id: s.id,
                  cells: [
                    s.employee.name,
                    dateTime(s.startsAt),
                    dateTime(s.endsAt),
                  ],
                }))}
              />
              <Button to="/shifts">Full station schedule</Button>
            </Card>
            <Card title="Fuel operations">
              <Table
                columns={[
                  "Fuel type",
                  "Orders today",
                  "Requested litres today",
                ]}
                empty="No fuel requests today."
                rows={d.fuel.requestedToday.map((f) => ({
                  id: f.fuelTypeName,
                  cells: [
                    f.fuelTypeName,
                    f._count._all,
                    String(f._sum.orderedVolume ?? "Unavailable"),
                  ],
                }))}
              />
              <Table
                columns={["Fuel type", "Recorded dispensed litres today"]}
                empty="No completed fuel measurements recorded today."
                rows={d.fuel.recordedDispensedToday.map((f) => ({
                  id: f.fuelTypeName,
                  cells: [
                    f.fuelTypeName,
                    f._sum.dispensedVolume === null
                      ? "Unavailable"
                      : String(f._sum.dispensedVolume),
                  ],
                }))}
              />
              <p>
                {d.hardware.pumps} configured pumps · {d.hardware.tanks}{" "}
                configured tanks. Live tank levels and pump measurements are
                unavailable.
              </p>
            </Card>
            <Card title="Recent station activity">
              <Table
                columns={["Order", "Transition", "Recorded"]}
                empty="No station activity."
                rows={d.activity.map((e) => ({
                  id: e.id,
                  cells: [
                    <Button to={`/orders/${e.orderId}`}>#{e.orderId}</Button>,
                    `${e.fromStatus || "Created"} → ${e.toStatus}`,
                    dateTime(e.createdAt),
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
