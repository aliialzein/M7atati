import { focusFormSection } from "../../lib/presentation.js";
import { BreadcrumbEntity } from "../../components/Breadcrumbs.jsx";
import DirectorySelect from "../../components/DirectorySelect.jsx";
import { useDirectoryFilters } from "../../lib/useDirectoryFilters.js";
import { query } from "../../api/client.js";
import { useResource } from "../../api/hooks.js";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { has } from "../../app/access.js";
import {
  Badge,
  Button,
  Card,
  Field,
  Pagination,
  Resource,
  Table,
  Title,
} from "../../components/ui.jsx";
import { ManagedStation } from "../../features/stations/ManagedStation.jsx";
import {
  Pumps,
  StationAdmin,
  StationForm,
} from "../../features/stations/StationManagement.jsx";

function AdminStations({ user }) {
  const {
    params,
    text,
    search: changeSearch,
    change,
    reset,
    page,
    setPage,
  } = useDirectoryFilters("branch");
  const search = params.get("search") || "",
    managerId = params.get("managerId") || "",
    isActive = params.get("isActive") || "";
  const selected = params.get("branch");
  const valid =
    /^[1-9][0-9]{0,9}$/.test(selected || "") && Number(selected) <= 2147483647;
  const result = useResource(
    query("/stations", {
      search,
      page,
      isActive,
      ...(managerId === "unassigned" ? { unassigned: "true" } : { managerId }),
    }),
    { scope: String(user.id), keepPreviousData: true },
  );
  const detail = useResource(valid ? `/stations/${selected}` : null);
  function refresh() {
    result.reload();
    if (valid) detail.reload();
  }
  return (
    <>
      <Title
        title="Stations"
        description="Branch details, manager assignments, and pump availability."
      >
        {!valid && has(user, "stations.create") && (
          <Button primary onClick={() => focusFormSection("create-station")}>
            Create station
          </Button>
        )}
      </Title>
      {!valid && (
        <Card title="Branch directory">
          <form
            className="filters"
            onSubmit={(event) => {
              event.preventDefault();
              change("search", text.trim());
            }}
          >
            <Field label="Station name, ID or address">
              <input
                type="search"
                value={text}
                maxLength={128}
                onChange={(event) => changeSearch(event.target.value)}
              />
            </Field>
            <Button type="submit">Search</Button>
            {has(user, "users.read") && (
              <DirectorySelect
                label="Manager"
                path="/users"
                collection="users"
                filters={{ role: "MANAGER" }}
                value={managerId}
                onChange={(v) => change("managerId", v)}
              />
            )}
            <Field label="Station status">
              <select
                value={isActive}
                onChange={(e) => change("isActive", e.target.value)}
              >
                <option value="">All statuses</option>
                <option value="true">Active</option>
                <option value="false">Inactive</option>
              </select>
            </Field>
            <Button onClick={reset}>Reset filters</Button>
          </form>
          <Resource result={result}>
            {({ stations, pagination }) => (
              <>
                <p role="status">
                  {pagination.total}{" "}
                  {search || managerId || isActive
                    ? "matching stations"
                    : "stations"}
                  {result.refreshing ? " · Updating results…" : ""}
                </p>
                <Table
                  empty={
                    search || managerId || isActive
                      ? "No matching stations. Try changing or resetting filters."
                      : "No stations are available."
                  }
                  columns={["ID", "Station", "Address", "Manager ID", "Status"]}
                  rows={stations.map((station) => ({
                    id: station.id,
                    cells: [
                      `#${station.id}`,
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => change("branch", station.id, false)}
                      >
                        {station.name}
                      </button>,
                      station.address ?? "—",
                      station.managerId ?? "—",
                      <Badge tone={station.isActive ? "green" : ""}>
                        {station.isActive ? "Active" : "Inactive"}
                      </Badge>,
                    ],
                  }))}
                />
                <Pagination data={pagination} page={page} setPage={setPage} />
              </>
            )}
          </Resource>
        </Card>
      )}
      {selected && !valid && (
        <p className="notice error" role="alert">
          Invalid branch number.
        </p>
      )}
      {valid && (
        <Resource result={detail}>
          {({ station }) => (
            <>
              <BreadcrumbEntity kind="station" label={station.name} />
              <Card
                title={station.name}
                action={
                  <Button onClick={() => change("branch", null, false)}>
                    Back to stations
                  </Button>
                }
              >
                <p>{station.address}</p>
              </Card>
              <Pumps station={station} />
              {has(user, "stations.update") && (
                <StationAdmin
                  key={station.id}
                  station={station}
                  refresh={refresh}
                  user={user}
                />
              )}
            </>
          )}
        </Resource>
      )}
      {!valid && has(user, "stations.create") && (
        <StationForm refresh={refresh} />
      )}
    </>
  );
}

export default function StationsPage() {
  const { user } = useAuth();
  return user.role === "MANAGER" ? (
    <ManagedStation>
      {(station) => (
        <>
          <Title
            title={station.name}
            description="Station and pump availability."
          />
          {has(user, "payments.manage") && <Pumps station={station} />}
        </>
      )}
    </ManagedStation>
  ) : (
    <AdminStations user={user} />
  );
}
