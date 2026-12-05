import { useState } from "react";
import { branchPath } from "../../app/access.js";
import { query } from "../../api/client.js";
import { useResource } from "../../api/hooks.js";
import {
  Card,
  Button,
  DateFields,
  Resource,
  Table,
  Title,
} from "../../components/ui.jsx";
import { humanize } from "../../lib/format.js";
import { historicalRangeError } from "../../lib/attendance-report.js";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { BranchWorkspace } from "../../features/stations/BranchWorkspace.jsx";

function StationAnalytics({ station, user }) {
  const [filters, setFilters] = useState({ from: "", to: "" });
  const invalid = historicalRangeError(filters.from, filters.to);
  const result = useResource(
    invalid
      ? null
      : query(`${branchPath(user, station.id)}/analytics`, {
          from: filters.from,
          to: filters.to,
        }),
  );
  return (
    <>
      <Title title="Station analytics" description={station.name} />
      <Card title="Reporting period">
        <div className="filters">
          <DateFields
            historical
            {...filters}
            onChange={(key, value) =>
              setFilters((current) => ({ ...current, [key]: value }))
            }
          />
          <Button onClick={() => setFilters({ from: "", to: "" })}>
            Clear dates
          </Button>
        </div>
        {invalid && (
          <p className="notice error" role="alert">
            {invalid}
          </p>
        )}
      </Card>
      <Resource result={result}>
        {({ attendance, orders }) => (
          <>
            <div className="card-grid">
              {[
                ["Orders", orders.totalOrders],
                ["Attendance records", attendance.totalRecords],
                ["Open attendance", attendance.openRecords],
                ["Closed attendance", attendance.closedRecords],
              ].map(([label, value]) => (
                <Card key={label} title={label}>
                  <p className="stat">{value}</p>
                </Card>
              ))}
            </div>
            <Card title="Orders by status">
              <Table
                columns={["Status", "Orders"]}
                rows={Object.entries(orders.countsByStatus).map(
                  ([status, value]) => ({
                    id: status,
                    cells: [humanize(status), value],
                  }),
                )}
              />
            </Card>
          </>
        )}
      </Resource>
    </>
  );
}
export default function AnalyticsPage() {
  const { user } = useAuth();
  return (
    <BranchWorkspace title="Analytics" returnTo="/reports">
      {(station) => (
        <StationAnalytics key={station.id} station={station} user={user} />
      )}
    </BranchWorkspace>
  );
}
