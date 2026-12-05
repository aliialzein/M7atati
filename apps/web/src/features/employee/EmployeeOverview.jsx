import { useAuth } from "../auth/AuthProvider.jsx";
import { has } from "../../app/access.js";
import { useEmployeeResource } from "./useEmployeeResource.js";
import { currentWeek, moveDate, employeeTime } from "./employee.js";
import { Button, Card, Resource } from "../../components/ui.jsx";
export default function EmployeeOverview() {
  const { user } = useAuth();
  const attendance = useEmployeeResource(
    has(user, "attendance.read") ? "/employee/attendance/current" : null,
  );
  const work = useEmployeeResource(
    has(user, "orders.read") ? "/employee/orders/mine?limit=1" : null,
  );
  const queue = useEmployeeResource(
    has(user, "orders.read") ? "/employee/orders?status=PENDING&limit=1" : null,
  );
  const shifts = useEmployeeResource(
    has(user, "shifts.read")
      ? `/employee/shifts?weekStart=${currentWeek()}&limit=20`
      : null,
  );
  const nextShifts = useEmployeeResource(
    has(user, "shifts.read")
      ? `/employee/shifts?weekStart=${moveDate(currentWeek(), 7)}&limit=20`
      : null,
  );
  return (
    <>
      {has(user, "attendance.read") && (
        <Card title="Current attendance">
          <Resource result={attendance}>
            {(data) => (
              <>
                <p>
                  {data.state === "CHECKED_IN" ? "Checked in" : "Checked out"}
                </p>
                <p>
                  Station: {data.assignedStation?.name || "No station assigned"}
                </p>
                {data.openRecord && (
                  <p>Checked in: {employeeTime(data.openRecord.clockInAt)}</p>
                )}
              </>
            )}
          </Resource>
          <Button to="/attendance">Open attendance</Button>
        </Card>
      )}
      {has(user, "orders.read") && (
        <Card title="Assigned orders">
          <Resource result={work}>
            {(data) => (
              <p>{data.pagination.total} assigned in-progress orders.</p>
            )}
          </Resource>
          <Button to="/orders">Open My Work and orders</Button>
        </Card>
      )}
      {has(user, "orders.read") && (
        <Card title="Pending orders">
          <Resource result={queue}>
            {(data) => (
              <p>
                {data.pagination.total} eligible pending orders at your station.
              </p>
            )}
          </Resource>
        </Card>
      )}
      {has(user, "shifts.read") && (
        <Card title="This week's shifts">
          <Resource result={shifts}>
            {(data) => (
              <>
                <p>{data.pagination.total} shifts overlap this week.</p>
                {data.shifts
                  .filter((shift) => Date.parse(shift.endsAt) > Date.now())
                  .slice(0, 3)
                  .map((shift) => (
                    <p key={shift.id}>
                      {shift.station.name}: {employeeTime(shift.startsAt)} →{" "}
                      {employeeTime(shift.endsAt)}
                    </p>
                  ))}
              </>
            )}
          </Resource>
          <Resource result={nextShifts}>
            {(data) => (
              <>
                <p>Next week: {data.pagination.total} scheduled shifts.</p>
                {data.shifts.slice(0, 3).map((shift) => (
                  <p key={shift.id}>
                    {shift.station.name}: {employeeTime(shift.startsAt)} →{" "}
                    {employeeTime(shift.endsAt)}
                  </p>
                ))}
              </>
            )}
          </Resource>
          <Button to="/shifts">Open weekly schedule</Button>
        </Card>
      )}
    </>
  );
}
