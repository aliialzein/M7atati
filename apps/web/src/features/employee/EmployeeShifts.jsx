import { useState } from "react";
import { query } from "../../api/client.js";
import {
  Button,
  Card,
  Pagination,
  Resource,
  Table,
  Title,
} from "../../components/ui.jsx";
import { useEmployeeResource } from "./useEmployeeResource.js";
import { currentWeek, moveDate, employeeTime } from "./employee.js";

export default function EmployeeShifts() {
  const [week, setWeek] = useState(currentWeek);
  const [page, setPage] = useState(1);
  const result = useEmployeeResource(
    query("/employee/shifts", { weekStart: week, page, limit: 20 }),
  );
  function select(value) {
    setWeek(value);
    setPage(1);
  }
  return (
    <>
      <Title
        title="My shifts"
        description="Monday-based schedule · Asia/Beirut"
      />
      <Card title={`${week} to ${moveDate(week, 6)}`}>
        <div className="actions">
          <Button onClick={() => select(moveDate(week, -7))}>
            Previous week
          </Button>
          <Button onClick={() => select(currentWeek())}>Current Week</Button>
          <Button onClick={() => select(moveDate(week, 7))}>Next week</Button>
          <Button onClick={result.reload}>Refresh shifts</Button>
        </div>
        <Resource result={result}>
          {(data) => (
            <>
              <p>
                {data.pagination.total} shifts overlap this week. Full start/end
                dates include overnight and cross-week shifts.
              </p>
              <Table
                columns={["Shift", "Station", "Starts", "Ends"]}
                empty="No shifts scheduled for this week."
                rows={data.shifts.map((shift) => ({
                  id: shift.id,
                  cells: [
                    `#${shift.id}`,
                    shift.station.name +
                      (shift.station.isActive ? "" : " (Inactive)"),
                    employeeTime(shift.startsAt),
                    employeeTime(shift.endsAt),
                  ],
                }))}
              />
              <Pagination
                data={data.pagination}
                page={page}
                setPage={setPage}
              />
            </>
          )}
        </Resource>
      </Card>
    </>
  );
}
