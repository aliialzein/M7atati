import { useState } from "react";
import { api, query } from "../../api/client.js";
import { useResource, useAction } from "../../api/hooks.js";
import {
  Button,
  Card,
  Field,
  Pagination,
  Resource,
  Status,
  Title,
} from "../../components/ui.jsx";
import ConfirmAction from "../../components/ConfirmAction.jsx";
import DirectorySelect from "../../components/DirectorySelect.jsx";
import { useAuth } from "../auth/AuthProvider.jsx";
import { ManagedStation } from "../stations/ManagedStation.jsx";
import { currentWeek, moveDate, employeeTime } from "../employee/employee.js";
import { beirutLocal } from "../../lib/attendance-report.js";
import { scheduleError, scheduleInstant, touchesDay } from "./schedule.js";

export default function ShiftSchedule() {
  const { user } = useAuth();
  return user.role === "MANAGER" ? (
    <ManagedStation>
      {(station) => <Schedule station={station} />}
    </ManagedStation>
  ) : (
    <Schedule />
  );
}
function Schedule({ station }) {
  const [notice, setNotice] = useState("");
  const { user } = useAuth(),
    canManage =
      user.role === "HR" && user.permissions.includes("shifts.manage");
  const [week, setWeek] = useState(currentWeek),
    [stationId, setStation] = useState(station?.id || ""),
    [employeeId, setEmployee] = useState(""),
    [status, setStatus] = useState("active"),
    [page, setPage] = useState(1),
    [editing, setEditing] = useState(null);
  const result = useResource(
    query(station ? `/manager/stations/${station.id}/shifts` : "/shifts", {
      from: week,
      to: moveDate(week, 6),
      stationId: station ? undefined : stationId,
      employeeId,
      status,
      page,
      limit: 100,
    }),
    { scope: String(user.id) },
  );
  const action = useAction(),
    days = Array.from({ length: 7 }, (_, i) => moveDate(week, i));
  const changeWeek = (value) => {
    setWeek(value);
    setPage(1);
    setEditing(null);
  };
  const shiftCard = (s) => (
    <article className="shift-card" key={s.id}>
      <strong>
        {s.employee.name} · #{s.id}
      </strong>
      <span>{s.station.name}</span>
      <span>
        {employeeTime(s.startsAt)} → {employeeTime(s.endsAt)}
      </span>
      {s.cancelledAt ? (
        <span>Cancelled</span>
      ) : (
        canManage &&
        Date.parse(s.startsAt) > Date.now() && (
          <div className="actions">
            <Button onClick={() => setEditing(s)}>Edit shift #{s.id}</Button>
            <ConfirmAction
              title={`Cancel shift #${s.id}?`}
              description="The schedule will be retained as cancelled. Started work and attendance history cannot be cancelled."
              action={action}
              onConfirm={() =>
                action.run(async () => {
                  await api(`/shifts/${s.id}/cancel`, {
                    method: "POST",
                    body: {},
                  });
                  result.reload();
                }, "Shift cancelled.")
              }
              danger
            >
              Cancel shift #{s.id}
            </ConfirmAction>
          </div>
        )
      )}
    </article>
  );
  return (
    <>
      <Title
        title="Shifts"
        description="Weekly employee schedules · Asia/Beirut. Adjacent and overnight shifts are supported."
      />
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      <Card title={station ? `${station.name} schedule` : "Workforce schedule"}>
        <div className="filters">
          {!station && (
            <DirectorySelect
              label="Station"
              path="/shifts/stations"
              collection="stations"
              unassigned={false}
              value={stationId}
              onChange={(v) => {
                setStation(v);
                setEmployee("");
                setPage(1);
                setEditing(null);
              }}
            />
          )}
          <DirectorySelect
            label="Employee"
            path="/users"
            collection="users"
            unassigned={false}
            filters={{ role: "EMPLOYEE", stationId }}
            value={employeeId}
            onChange={(v) => {
              setEmployee(v);
              setPage(1);
            }}
          />
          <Field label="Schedule status">
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="active">Active</option>
              <option value="cancelled">Cancelled</option>
              <option value="all">All</option>
            </select>
          </Field>
          <Button
            onClick={() => {
              setStation(station?.id || "");
              setEmployee("");
              setStatus("active");
              changeWeek(currentWeek());
            }}
          >
            Reset filters
          </Button>
        </div>
        <div className="actions">
          <Button onClick={() => changeWeek(moveDate(week, -7))}>
            Previous week
          </Button>
          <Button onClick={() => changeWeek(currentWeek())}>
            Current week
          </Button>
          <Button onClick={() => changeWeek(moveDate(week, 7))}>
            Next week
          </Button>
          <Button onClick={result.reload}>Refresh schedule</Button>
        </div>
        <h3>
          {week} to {moveDate(week, 6)}
        </h3>
        <Status action={action} />
        <Resource result={result}>
          {(data) => (
            <>
              <p>
                {data.pagination.total} shifts overlap this week. Showing up to
                100 per page.
              </p>
              {!data.shifts.length ? (
                <p className="empty">No shifts scheduled for this selection.</p>
              ) : (
                <>
                  <div className="schedule-week">
                    <table>
                      <caption>Employee weekly schedule (Asia/Beirut)</caption>
                      <thead>
                        <tr>
                          <th>Employee</th>
                          {days.map((d) => (
                            <th key={d}>
                              {new Intl.DateTimeFormat("en-GB", {
                                weekday: "short",
                                timeZone: "UTC",
                              }).format(new Date(d + "T12:00Z"))}
                              <br />
                              {d}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {[
                          ...new Map(
                            data.shifts.map((s) => [s.employeeId, s.employee]),
                          ).values(),
                        ].map((e) => (
                          <tr key={e.id}>
                            <th>{e.name}</th>
                            {days.map((d) => (
                              <td key={d}>
                                {data.shifts
                                  .filter(
                                    (s) =>
                                      s.employeeId === e.id && touchesDay(s, d),
                                  )
                                  .map(shiftCard)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="schedule-agenda">
                    {days.map((d) => (
                      <section key={d}>
                        <h3>{d}</h3>
                        {data.shifts
                          .filter((s) => touchesDay(s, d))
                          .map(shiftCard)}
                      </section>
                    ))}
                  </div>
                </>
              )}
              <Pagination
                data={data.pagination}
                page={page}
                setPage={setPage}
              />
            </>
          )}
        </Resource>
      </Card>
      {canManage && (
        <ScheduleForm
          key={editing?.id || `new-${stationId}`}
          shift={editing}
          initialStation={stationId}
          close={() => setEditing(null)}
          refresh={() => {
            setNotice("Shift saved.");
            result.reload();
            setEditing(null);
          }}
        />
      )}
      <p className="muted">
        Started shifts and attendance evidence are protected. Managers and
        employees cannot change schedules.
      </p>
    </>
  );
}
function ScheduleForm({ shift, initialStation, refresh, close }) {
  const [stationId, setStation] = useState(
      shift?.stationId || initialStation || "",
    ),
    [employeeId, setEmployee] = useState(shift?.employeeId || ""),
    [start, setStart] = useState(
      shift ? beirutLocal(new Date(shift.startsAt)) : "",
    ),
    [end, setEnd] = useState(shift ? beirutLocal(new Date(shift.endsAt)) : ""),
    [error, setError] = useState("");
  const action = useAction();
  return (
    <Card title={shift ? `Edit shift #${shift.id}` : "Create future shift"}>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          const invalid =
            scheduleError(start, end) ||
            (!stationId || !employeeId
              ? "Choose a station and an employee."
              : "");
          setError(invalid);
          if (invalid) return;
          action.run(async () => {
            await api(shift ? `/shifts/${shift.id}` : "/shifts", {
              method: shift ? "PATCH" : "POST",
              body: {
                startsAt: scheduleInstant(start),
                endsAt: scheduleInstant(end),
                ...(shift
                  ? {}
                  : {
                      stationId: Number(stationId),
                      employeeId: Number(employeeId),
                    }),
              },
            });
            refresh();
            if (!shift) {
              setStart("");
              setEnd("");
            }
          }, "Shift saved.");
        }}
      >
        {shift ? (
          <p>
            Employee #{employeeId} · station #{stationId}. Assignment is
            preserved.
          </p>
        ) : (
          <>
            <DirectorySelect
              label="Scheduling station"
              path="/shifts/stations"
              filters={{ isActive: "true" }}
              collection="stations"
              unassigned={false}
              value={stationId}
              onChange={(v) => {
                setStation(v);
                setEmployee("");
              }}
            />
            {stationId && (
              <DirectorySelect
                label="Scheduling employee"
                path="/users"
                collection="users"
                unassigned={false}
                filters={{ role: "EMPLOYEE", stationId, isActive: "true" }}
                value={employeeId}
                onChange={setEmployee}
              />
            )}
          </>
        )}
        <Field label="Shift starts (Beirut)">
          <input
            type="datetime-local"
            required
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </Field>
        <Field label="Shift ends (Beirut)">
          <input
            type="datetime-local"
            required
            min={start || undefined}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </Field>
        <Button type="submit" primary pending={action.pending}>
          {shift ? "Save shift" : "Create shift"}
        </Button>
        {shift && <Button onClick={close}>Close edit</Button>}
      </form>
      {error && <p role="alert">{error}</p>}
      <Status action={action} />
    </Card>
  );
}
