import { statusLabel } from "../../features/customer/tracking.js";
import { useCustomerRefresh } from "../../features/customer/useCustomerRefresh.js";
import EmployeeOverview from "../../features/employee/EmployeeOverview.jsx";
import { employeeScope } from "../../features/employee/useEmployeeResource.js";
import { useResource } from "../../api/hooks.js";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { Button, Card, Resource, Table, Title } from "../../components/ui.jsx";
import { dateTime, humanize } from "../../lib/format.js";

function HrOverview() {
  const employees = useResource("/users?role=EMPLOYEE&limit=5");
  const active = useResource("/users?role=EMPLOYEE&isActive=true&limit=1");
  const inactive = useResource("/users?role=EMPLOYEE&isActive=false&limit=1");
  const attendance = useResource("/attendance?limit=3");
  const shifts = useResource("/shifts?limit=3");
  return (
    <>
      <Card title="Employee overview">
        <Resource result={employees}>
          {(data) => (
            <>
              <p>
                {data.pagination.total} employees in your authorized directory.
              </p>
              <Table
                columns={["Employee", "Station", "Status"]}
                rows={data.users.map((person) => ({
                  id: person.id,
                  cells: [
                    person.name,
                    person.stationId ?? "Unassigned",
                    person.isActive ? "Active" : "Inactive",
                  ],
                }))}
              />
              <Button to="/people">Open employee directory</Button>
            </>
          )}
        </Resource>
      </Card>
      <Card title="Employee status">
        <Resource result={active}>
          {(d) => <p>{d.pagination.total} active Employees</p>}
        </Resource>
        <Resource result={inactive}>
          {(d) => <p>{d.pagination.total} inactive Employees</p>}
        </Resource>
      </Card>
      <Card title="Work records">
        <Resource result={attendance}>
          {(d) => (
            <p>
              {d.pagination.total} attendance records; historical station
              assignments are retained.
            </p>
          )}
        </Resource>
        <Resource result={shifts}>
          {(d) => <p>{d.pagination.total} scheduled shifts</p>}
        </Resource>
        <Button to="/attendance">Browse attendance</Button>
        <Button to="/shifts">Open shift schedule</Button>
      </Card>
    </>
  );
}
function CustomerOverview() {
  const { user } = useAuth();
  const orders = useResource("/orders/mine?limit=5", {
    scope: String(user.id),
  });
  useCustomerRefresh(orders);
  return (
    <>
      <Card title="Recent orders">
        <Resource result={orders}>
          {(data) => (
            <>
              <p>{data.pagination.total} orders in your history.</p>
              <Table
                columns={["Order", "Status", "Created"]}
                rows={data.orders.map((order) => ({
                  id: order.id,
                  cells: [
                    <Button to={`/orders/${order.id}`}>#{order.id}</Button>,
                    statusLabel(order.status),
                    dateTime(order.createdAt),
                  ],
                }))}
              />
            </>
          )}
        </Resource>
      </Card>
      <p className="muted">
        View owned order history, recorded progress and eligible unpaid
        cancellations.
      </p>
      <Button to="/orders">My Orders</Button>
      <Button to="/order-fuel" primary>
        Order Fuel
      </Button>
    </>
  );
}
export default function RoleHome() {
  const { user } = useAuth();
  const title = {
    HR: "HR dashboard",
    EMPLOYEE: "Employee dashboard",
    CUSTOMER: "Customer dashboard",
    SECURITY: "Security dashboard",
  }[user.role];
  return (
    <>
      <Title title={title} description={`Welcome, ${user.name}`} />
      <Card title="Your account">
        <p>
          {user.name} · {user.email}
        </p>
        <p>Role: {humanize(user.role)}</p>
        <p>Assigned station: {user.stationId ?? "No station assigned"}</p>
        <Button to="/profile">View profile</Button>
      </Card>
      {user.role === "HR" && <HrOverview />}
      {user.role === "EMPLOYEE" && (
        <EmployeeOverview key={employeeScope(user)} />
      )}
      {user.role === "CUSTOMER" && <CustomerOverview key={user.id} />}
      {user.role === "SECURITY" && (
        <Card title="Security workspace">
          <p>
            Your authenticated account and station assignment are available
            above. Live alerts, cameras and device monitoring are not integrated
            into this dashboard.
          </p>
        </Card>
      )}
    </>
  );
}
