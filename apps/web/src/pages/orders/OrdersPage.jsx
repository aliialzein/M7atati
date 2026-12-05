import { useSearchParams } from "react-router-dom";
import { historicalRangeError } from "../../lib/attendance-report.js";
import { useCustomerRefresh } from "../../features/customer/useCustomerRefresh.js";
import CustomerOrders from "../../features/customer/CustomerOrders.jsx";
import EmployeeOrders from "../../features/employee/EmployeeOrders.jsx";
import { employeeScope } from "../../features/employee/useEmployeeResource.js";
import { branchPath } from "../../app/access.js";
import { query } from "../../api/client.js";
import { useResource } from "../../api/hooks.js";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { BranchWorkspace } from "../../features/stations/BranchWorkspace.jsx";
import {
  Badge,
  Button,
  Card,
  DateFields,
  Field,
  Pagination,
  Resource,
  Table,
  Title,
} from "../../components/ui.jsx";
import { dateTime, humanize, money } from "../../lib/format.js";
import { fulfillmentLabel, paymentView } from "../../lib/order-payment.js";

const statuses = [
  "AWAITING_PAYMENT",
  "PENDING",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
];

function BranchOrders({ user, station }) {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Math.min(1000000, Number(params.get("page")) || 1));
  const setPage = (value) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set("page", value);
      return next;
    });
  const defaults = {
    status: "",
    from: "",
    to: "",
    employee: "",
    employeeMode: "assigned",
  };
  const filters = Object.fromEntries(
    Object.entries(defaults).map(([key, value]) => [
      key,
      params.get(key) ?? value,
    ]),
  );
  const setFilters = (value) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      const prior = Object.fromEntries(
        Object.entries(defaults).map(([key, fallback]) => [
          key,
          current.get(key) ?? fallback,
        ]),
      );
      const values = typeof value === "function" ? value(prior) : value;
      for (const key of Object.keys(defaults)) {
        if (values[key]) next.set(key, values[key]);
        else next.delete(key);
      }
      next.delete("page");
      return next;
    });
  const employees = useResource(
    user.role === "MANAGER"
      ? `/manager/stations/${station.id}/order-employees`
      : null,
  );
  const invalid = historicalRangeError(filters.from, filters.to);
  const result = useResource(
    invalid
      ? null
      : query(`${branchPath(user, station.id)}/orders`, {
          page,
          status: filters.status,
          from: filters.from,
          to: filters.to,
          assignedEmployeeId:
            filters.employeeMode === "assigned" &&
            filters.employee !== "unassigned"
              ? filters.employee
              : "",
          completedByEmployeeId:
            filters.employeeMode === "completed" ? filters.employee : "",
          unassigned: filters.employee === "unassigned" ? "true" : "",
        }),
  );
  useCustomerRefresh(result, { poll: true });
  function update(key, value) {
    setPage(1);
    setFilters((state) => ({ ...state, [key]: value }));
  }
  return (
    <>
      <Title title="Branch orders" description={station.name} />
      <Card title="Order history">
        <div className="filters">
          <Field label="Status">
            <select
              value={filters.status}
              onChange={(event) => update("status", event.target.value)}
            >
              <option value="">All statuses</option>
              {statuses.map((status) => (
                <option value={status} key={status}>
                  {fulfillmentLabel(status)}
                </option>
              ))}
            </select>
          </Field>
          <DateFields historical {...filters} onChange={update} />
          {user.role === "MANAGER" && (
            <>
              <Field label="Employee filter">
                <select
                  value={filters.employeeMode}
                  onChange={(e) => {
                    setPage(1);
                    setFilters((current) => ({
                      ...current,
                      employeeMode: e.target.value,
                      employee: "",
                    }));
                  }}
                >
                  <option value="assigned">Assigned employee</option>
                  <option value="completed">Completed by employee</option>
                </select>
              </Field>
              <Resource result={employees}>
                {({ employees: choices }) => (
                  <Field label="Employee">
                    <select
                      value={filters.employee}
                      onChange={(e) => update("employee", e.target.value)}
                    >
                      <option value="">All employees</option>
                      {filters.employeeMode === "assigned" && (
                        <option value="unassigned">Unassigned orders</option>
                      )}
                      {choices.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name}
                          {e.eligible ? "" : " (history)"}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </Resource>
              <Button
                onClick={() => {
                  setPage(1);
                  setFilters(defaults);
                  result.reload();
                }}
              >
                Reset
              </Button>
            </>
          )}
        </div>
        {invalid && (
          <p className="notice error" role="alert">
            {invalid}
          </p>
        )}
        <Resource result={result}>
          {({ orders, pagination }) => (
            <>
              <Table
                columns={[
                  "Order",
                  "Fuel",
                  "Payment method / status",
                  "Quantity",
                  "Amount",
                  "Status",
                  "Created",
                  "Assigned employee",
                  "Completed by",
                ]}
                rows={orders.map((row) => ({
                  id: row.id,
                  cells: [
                    <Button
                      to={query(`/orders/${row.id}`, {
                        ...Object.fromEntries(params),
                        branch: user.role === "ADMIN" ? station.id : null,
                      })}
                    >
                      #{row.id}
                    </Button>,
                    `${row.fuelType.name} / ${humanize(row.fulfillmentType || "Unknown")}`,
                    `${paymentView(row).method} / ${paymentView(row).status}`,
                    `${row.orderedVolume} L`,
                    money(row.orderedAmountMinor, row.currency),
                    <Badge>{fulfillmentLabel(row.status)}</Badge>,
                    dateTime(row.createdAt),
                    row.assignee?.name ||
                      (row.assignedEmployeeId
                        ? `Employee #${row.assignedEmployeeId}`
                        : "Unassigned"),
                    row.completedByEmployeeName ||
                      (row.completedByEmployeeId
                        ? `Employee #${row.completedByEmployeeId}`
                        : "Unavailable"),
                  ],
                }))}
                empty="No orders match this view."
              />
              <Pagination data={pagination} page={page} setPage={setPage} />
            </>
          )}
        </Resource>
      </Card>
    </>
  );
}

export default function OrdersPage() {
  const { user } = useAuth();
  if (user.role === "CUSTOMER") return <CustomerOrders key={user.id} />;
  if (user.role === "EMPLOYEE")
    return <EmployeeOrders key={employeeScope(user)} />;
  return (
    <BranchWorkspace title="Orders" returnTo="/orders">
      {(station) => (
        <BranchOrders key={station.id} user={user} station={station} />
      )}
    </BranchWorkspace>
  );
}
