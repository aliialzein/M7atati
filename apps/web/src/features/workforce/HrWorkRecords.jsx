import { useState } from "react";
import { api, query } from "../../api/client.js";
import { useAction, useResource } from "../../api/hooks.js";
import { useAuth } from "../auth/AuthProvider.jsx";
import {
  Button,
  Card,
  Field,
  Pagination,
  Resource,
  Status,
  Table,
  Title,
} from "../../components/ui.jsx";
import { employeeTime, currentWeek, moveDate } from "../employee/employee.js";
import { beirutLocal, reportInstant } from "../../lib/attendance-report.js";

import { workRangeError } from "./hr.js";
export default function HrWorkRecords({ kind }) {
  const { user } = useAuth(),
    shifts = kind === "shifts";
  const [filters, setFilters] = useState({
      from: "",
      to: "",
      employeeId: "",
      stationId: "",
    }),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState(null),
    [editing, setEditing] = useState(null);
  const invalid = workRangeError(filters.from, filters.to),
    scope = String(user.id);
  const result = useResource(
    invalid
      ? null
      : query("/" + kind, {
          ...filters,
          from: reportInstant(filters.from),
          to: reportInstant(filters.to),
          page,
        }),
    { scope },
  );
  const change = (key, value) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setPage(1);
    setSelected(null);
  };
  function week(days) {
    const start = moveDate(filters.from?.slice(0, 10) || currentWeek(), days);
    setFilters((f) => ({
      ...f,
      from: start + "T00:00",
      to: moveDate(start, 7) + "T00:00",
    }));
    setPage(1);
    setSelected(null);
  }
  return (
    <>
      <Title
        title={shifts ? "Shifts" : "Attendance"}
        description="Global HR records · Asia/Beirut. Record stations preserve historical assignments."
      />
      <Card title={shifts ? "Shift schedule" : "Attendance records"}>
        <div className="filters">
          {["from", "to"].map((key) => (
            <Field
              key={key}
              label={
                key === "from" ? "From (Beirut)" : "To, exclusive (Beirut)"
              }
            >
              <input
                type="datetime-local"
                value={filters[key]}
                onChange={(e) => change(key, e.target.value)}
              />
            </Field>
          ))}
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
          {shifts && (
            <>
              <Button onClick={() => week(-7)}>Previous week</Button>
              <Button
                onClick={() => {
                  setFilters((f) => ({
                    ...f,
                    from: currentWeek() + "T00:00",
                    to: moveDate(currentWeek(), 7) + "T00:00",
                  }));
                  setPage(1);
                }}
              >
                Current week
              </Button>
              <Button onClick={() => week(7)}>Next week</Button>
            </>
          )}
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
                  shifts ? "Starts" : "Check-in",
                  shifts ? "Ends" : "Check-out",
                  "Details",
                ]}
                empty="No matching records."
                rows={data[kind].map((r) => ({
                  id: r.id,
                  cells: [
                    `${r.employee.name} (#${r.employeeId})`,
                    `${r.station.name} (#${r.stationId})`,
                    employeeTime(shifts ? r.startsAt : r.clockInAt),
                    !shifts && !r.clockOutAt
                      ? "Open attendance"
                      : employeeTime(shifts ? r.endsAt : r.clockOutAt),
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
            {employeeTime(shifts ? selected.startsAt : selected.clockInAt)} →{" "}
            {!shifts && !selected.clockOutAt
              ? "Open attendance"
              : employeeTime(shifts ? selected.endsAt : selected.clockOutAt)}
          </p>
          <p>
            Recorded: {employeeTime(selected.createdAt)}. Attendance is
            read-only; historical station attribution is retained.
          </p>
          <Button onClick={() => setSelected(null)}>Close record</Button>
          {shifts &&
            user.permissions.includes("shifts.manage") &&
            Date.parse(selected.startsAt) > Date.now() && (
              <Button onClick={() => setEditing(selected)}>
                Edit future shift
              </Button>
            )}
        </Card>
      )}
      {shifts && user.permissions.includes("shifts.manage") && (
        <ShiftForm
          key={editing?.id || "new"}
          shift={editing}
          close={() => setEditing(null)}
          refresh={() => {
            result.reload();
            setSelected(null);
            setEditing(null);
          }}
        />
      )}
      {shifts && (
        <p className="muted">
          Future and overnight shifts are supported. Cancellation is unavailable
          pending approval of a history-preserving lifecycle. Repeated local
          times at the autumn transition use the earlier offset.
        </p>
      )}
    </>
  );
}
function ShiftForm({ shift, refresh, close }) {
  const [employeeId, setEmployeeId] = useState(""),
    [search, setSearch] = useState(""),
    [startsAt, setStarts] = useState(
      shift ? beirutLocal(new Date(shift.startsAt)) : "",
    ),
    [endsAt, setEnds] = useState(
      shift ? beirutLocal(new Date(shift.endsAt)) : "",
    ),
    [validation, setValidation] = useState("");
  const employees = useResource(
      query("/users", {
        role: "EMPLOYEE",
        isActive: "true",
        search,
        limit: 100,
      }),
    ),
    action = useAction();
  return (
    <Card title={shift ? `Edit shift #${shift.id}` : "Create future shift"}>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          const err = workRangeError(startsAt, endsAt);
          setValidation(err);
          if (err) return;
          action.run(async () => {
            const person = employees.data?.users.find(
              (u) => u.id === Number(employeeId),
            );
            await api(shift ? `/shifts/${shift.id}` : "/shifts", {
              method: shift ? "PATCH" : "POST",
              body: {
                startsAt: reportInstant(startsAt),
                endsAt: reportInstant(endsAt),
                ...(shift
                  ? {}
                  : {
                      employeeId: Number(employeeId),
                      stationId: person?.stationId,
                    }),
              },
            });
            refresh();
          }, "Shift saved.");
        }}
      >
        {!shift && (
          <>
            <Field label="Find employee for scheduling">
              <input
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setEmployeeId("");
                }}
                maxLength={128}
              />
            </Field>
            <Resource result={employees}>
              {({ users }) => (
                <Field label="Assigned Employee and station">
                  <select
                    required
                    value={employeeId}
                    onChange={(e) => setEmployeeId(e.target.value)}
                  >
                    <option value="">
                      Select an Employee (search to narrow the first 100)
                    </option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} · station #{u.stationId}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </Resource>
          </>
        )}
        {shift && (
          <p>
            Employee #{shift.employeeId} · station #{shift.stationId}.
            Assignment is immutable; only future times can change.
          </p>
        )}
        <Field label="Shift starts (Beirut)">
          <input
            type="datetime-local"
            required
            value={startsAt}
            onChange={(e) => setStarts(e.target.value)}
          />
        </Field>
        <Field label="Shift ends (Beirut)">
          <input
            type="datetime-local"
            required
            value={endsAt}
            onChange={(e) => setEnds(e.target.value)}
          />
        </Field>
        <Button type="submit" primary disabled={action.pending}>
          {shift ? "Save shift" : "Create shift"}
        </Button>
        {shift && <Button onClick={close}>Close edit</Button>}
      </form>
      {validation && <p role="alert">{validation}</p>}
      <Status action={action} />
    </Card>
  );
}
