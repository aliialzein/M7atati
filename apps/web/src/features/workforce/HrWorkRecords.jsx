import { useState } from "react";
import { query } from "../../api/client.js";
import { useResource } from "../../api/hooks.js";
import { useAuth } from "../auth/AuthProvider.jsx";
import {
  Button,
  Card,
  DateFields,
  Field,
  Pagination,
  Resource,
  Table,
  Title,
} from "../../components/ui.jsx";
import { employeeTime } from "../employee/employee.js";
import { historicalRangeError } from "../../lib/attendance-report.js";

// HR attendance remains read-only. Scheduling now has its own weekly view.
export default function HrWorkRecords() {
  const { user } = useAuth();
  const [filters, setFilters] = useState({
      from: "",
      to: "",
      employeeId: "",
      stationId: "",
    }),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState(null);
  const invalid = historicalRangeError(filters.from, filters.to);
  const result = useResource(
    invalid ? null : query("/attendance", { ...filters, page }),
    { scope: String(user.id) },
  );
  const change = (key, value) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setPage(1);
    setSelected(null);
  };
  return (
    <>
      <Title
        title="Attendance"
        description="Global HR records · Asia/Beirut. Record stations preserve historical assignments."
      />
      <Card title="Attendance records">
        <div className="filters">
          <DateFields {...filters} onChange={change} historical />
          {["employeeId", "stationId"].map((key) => (
            <Field
              key={key}
              label={key === "employeeId" ? "Employee ID" : "Station ID"}
            >
              <input
                type="number"
                min="1"
                max="2147483647"
                value={filters[key]}
                onChange={(e) => change(key, e.target.value)}
              />
            </Field>
          ))}
          <Button
            onClick={() => {
              setFilters({ from: "", to: "", employeeId: "", stationId: "" });
              setPage(1);
              setSelected(null);
              result.reload();
            }}
          >
            Reset
          </Button>
          <Button onClick={result.reload} disabled={result.loading}>
            Refresh records
          </Button>
        </div>
        {invalid && <p role="alert">{invalid}</p>}
        <Resource result={result}>
          {(data) => (
            <>
              <p>{data.pagination.total} records</p>
              <Table
                columns={[
                  "Employee",
                  "Recorded station",
                  "Check-in",
                  "Check-out",
                  "Details",
                ]}
                empty="No matching records."
                rows={data.attendance.map((r) => ({
                  id: r.id,
                  cells: [
                    `${r.employee.name} (#${r.employeeId})`,
                    `${r.station.name} (#${r.stationId})`,
                    employeeTime(r.clockInAt),
                    r.clockOutAt
                      ? employeeTime(r.clockOutAt)
                      : "Open attendance",
                    <Button onClick={() => setSelected(r)}>
                      View record #{r.id}
                    </Button>,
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
      {selected && (
        <Card title={`Record #${selected.id}`}>
          <p>
            Employee #{selected.employeeId} · recorded station #
            {selected.stationId}
          </p>
          <p>
            {employeeTime(selected.clockInAt)} →{" "}
            {selected.clockOutAt
              ? employeeTime(selected.clockOutAt)
              : "Open attendance"}
          </p>
          <p>
            Recorded: {employeeTime(selected.createdAt)}. Attendance is
            read-only; historical station attribution is retained.
          </p>
          <Button onClick={() => setSelected(null)}>Close record</Button>
        </Card>
      )}
    </>
  );
}
