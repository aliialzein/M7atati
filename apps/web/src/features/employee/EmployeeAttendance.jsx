import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client.js";
import { useAuth } from "../auth/AuthProvider.jsx";
import { Badge, Button, Card, Resource, Title } from "../../components/ui.jsx";
import { useEmployeeResource } from "./useEmployeeResource.js";
import { employeeTime, checkInRequest, actionMessage } from "./employee.js";

export default function EmployeeAttendance() {
  const { user } = useAuth();
  const result = useEmployeeResource("/employee/attendance/current");
  const request = useRef(checkInRequest(sessionStorage, user.id));
  const locked = useRef(false);
  const alive = useRef(true);
  const [action, updateAction] = useState({});
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const setAction = (value) => {
    if (alive.current) updateAction(value);
  };
  async function submit(kind, recordId) {
    if (locked.current) return;
    locked.current = true;
    setAction({ pending: true });
    try {
      // Reconcile before any new write; never trust the last rendered open state.
      const current = await api("/employee/attendance/current");
      if (!alive.current) return;
      if (kind === "in" && current.openRecord) {
        request.current.clear();
        setAction({
          message: "Already checked in. Current attendance refreshed.",
        });
        return;
      }
      if (kind === "in" && !current.canCheckIn)
        throw new Error(
          "Check-in requires an active assigned station and attendance permission.",
        );
      const { record } = await api(
        kind === "in"
          ? "/employee/attendance/check-in"
          : `/employee/attendance/${recordId}/check-out`,
        {
          method: "POST",
          body: kind === "in" ? { requestId: request.current.id() } : {},
        },
      );
      if (kind === "in") request.current.clear();
      setAction({
        record,
        message:
          kind === "in"
            ? "Checked in successfully."
            : "Checked out successfully.",
      });
    } catch (error) {
      // UUID remains available after uncertain network/server outcomes. GET is
      // refreshed before another attempt; check-out retries use the same record.
      setAction({ error: actionMessage(error), retry: { kind, recordId } });
    } finally {
      locked.current = false;
      if (alive.current) result.reload();
    }
  }
  return (
    <>
      <Title
        title="My attendance"
        description="Server-recorded times displayed in Asia/Beirut."
      />
      {action.error && (
        <div role="alert" className="notice error">
          <p>{action.error}</p>
          <Button
            disabled={action.pending}
            onClick={() => submit(action.retry.kind, action.retry.recordId)}
          >
            Retry last attendance action
          </Button>
        </div>
      )}
      {action.message && (
        <Card title="Last attendance update">
          <p role="status">{action.message}</p>
          {action.record && (
            <p>
              Record #{action.record.id}: checked in{" "}
              {employeeTime(action.record.clockInAt)}; checked out{" "}
              {employeeTime(action.record.clockOutAt)}
            </p>
          )}
        </Card>
      )}
      <Card
        title="Current attendance"
        action={
          <Button onClick={result.reload} disabled={action.pending}>
            Refresh attendance
          </Button>
        }
      >
        <Resource result={result}>
          {(data) => (
            <>
              <p>
                <Badge>
                  {data.state === "CHECKED_IN" ? "Checked in" : "Checked out"}
                </Badge>
              </p>
              <p>
                Assigned station:{" "}
                {data.assignedStation?.name || "No station assigned"}
                {data.assignedStation?.isActive === false ? " (Inactive)" : ""}
              </p>
              {data.openRecord && (
                <>
                  <p>
                    Open record #{data.openRecord.id} at{" "}
                    {data.openRecord.station.name}
                  </p>
                  <p>Checked in: {employeeTime(data.openRecord.clockInAt)}</p>
                </>
              )}
              {!data.canCheckIn && !data.canCheckOut && (
                <p className="notice">
                  Attendance actions are unavailable. Check your station
                  assignment, station status and permissions.
                </p>
              )}
              {data.canCheckIn && (
                <Button
                  primary
                  disabled={action.pending || result.loading || !!result.error}
                  onClick={() => submit("in")}
                >
                  {action.pending ? "Submitting…" : "Check In"}
                </Button>
              )}
              {data.canCheckOut && (
                <Button
                  primary
                  disabled={action.pending || result.loading || !!result.error}
                  onClick={() => submit("out", data.openRecord.id)}
                >
                  {action.pending ? "Submitting…" : "Check Out"}
                </Button>
              )}
            </>
          )}
        </Resource>
      </Card>
    </>
  );
}
