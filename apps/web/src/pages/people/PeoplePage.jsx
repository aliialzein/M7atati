import { focusFormSection } from "../../lib/presentation.js";
import DirectorySelect from "../../components/DirectorySelect.jsx";
import { useDirectoryFilters } from "../../lib/useDirectoryFilters.js";
import { BreadcrumbEntity } from "../../components/Breadcrumbs.jsx";
import { query } from "../../api/client.js";
import { useResource } from "../../api/hooks.js";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { canCreateEmployee, supportedRoles, has } from "../../app/access.js";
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
import { humanize } from "../../lib/format.js";
import {
  AccountForm,
  UserManagement,
} from "../../features/people/UserManagement.jsx";

export default function PeoplePage() {
  const { user } = useAuth();
  const {
    params,
    text,
    search: changeSearch,
    change,
    reset,
    page,
    setPage,
  } = useDirectoryFilters("person");
  const search = params.get("search") || "",
    status = params.get("isActive") || "",
    stationId = params.get("stationId") || "",
    role = params.get("role") || "";
  const selection = params.get("person");
  const selected =
    /^[1-9][0-9]{0,9}$/.test(selection || "") && Number(selection) <= 2147483647
      ? selection
      : null;
  const setSelected = (value) => change("person", value, false);
  const result = useResource(
    query("/users", {
      search,
      page,
      isActive: status,
      role: user.role === "HR" ? "EMPLOYEE" : role,
      ...(stationId === "unassigned" ? { unassigned: "true" } : { stationId }),
    }),
    {
      scope: `${user.id}:${user.role}:${user.permissions.join(",")}`,
      keepPreviousData: true,
    },
  );
  const detail = useResource(selected ? `/users/${selected}` : null);
  const stationOptions = useResource(
    user.role === "MANAGER" ? "/stations/managed" : "/stations/picker",
    { publicRead: user.role !== "MANAGER" },
  );
  const stations = (stationOptions.data?.stations || []).filter(
    (station) => station.isActive !== false,
  );
  function refresh() {
    result.reload();
    if (selected) detail.reload();
  }
  return (
    <>
      <Title
        title="People"
        description="Staff accounts and station assignments."
      >
        {!selected && canCreateEmployee(user) && (
          <Button
            primary
            disabled={stationOptions.loading || !!stationOptions.error}
            onClick={() => focusFormSection("create-staff-account")}
          >
            Create staff account
          </Button>
        )}
      </Title>
      {selection && !selected && (
        <p className="notice error" role="alert">
          Choose a valid account from the directory.
        </p>
      )}
      {!selected && (
        <Card title="People directory">
          <form
            className="filters"
            onSubmit={(event) => {
              event.preventDefault();
              change("search", text.trim());
            }}
          >
            <Field label="Name, email or user ID">
              <input
                type="search"
                value={text}
                maxLength={128}
                onChange={(event) => changeSearch(event.target.value)}
              />
            </Field>
            <Button type="submit">Search</Button>
            {user.role === "ADMIN" && (
              <Field label="Role">
                <select
                  value={role}
                  onChange={(e) => change("role", e.target.value)}
                >
                  <option value="">All roles</option>
                  {supportedRoles.map((r) => (
                    <option key={r} value={r}>
                      {humanize(r)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {user.role === "ADMIN" && has(user, "stations.read") ? (
              <DirectorySelect
                label="Station"
                path="/stations"
                collection="stations"
                value={stationId}
                onChange={(v) => change("stationId", v)}
              />
            ) : (
              user.role === "HR" && (
                <Field label="Station">
                  <select
                    value={stationId}
                    onChange={(e) => change("stationId", e.target.value)}
                  >
                    <option value="">All stations</option>
                    <option value="unassigned">Unassigned station</option>
                    {stations.map((station) => (
                      <option key={station.id} value={station.id}>
                        {station.name}
                      </option>
                    ))}
                  </select>
                </Field>
              )
            )}
            <Field label="Account status">
              <select
                value={status}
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
            {({ users, pagination }) => (
              <>
                <p role="status">
                  {pagination.total}{" "}
                  {search || role || stationId || status
                    ? "matching users"
                    : "users"}
                  {result.refreshing ? " · Updating results…" : ""}
                </p>
                <Table
                  empty={
                    search || role || stationId || status
                      ? "No matching users. Try changing or resetting filters."
                      : "No users are available."
                  }
                  columns={["ID", "Name", "Email", "Role", "Station", "Status"]}
                  rows={users.map((person) => ({
                    id: person.id,
                    cells: [
                      `#${person.id}`,
                      <button
                        className="text-button"
                        type="button"
                        onClick={() => setSelected(person.id)}
                      >
                        {person.name}
                      </button>,
                      person.email,
                      humanize(person.role),
                      person.stationId ?? "—",
                      <Badge tone={person.isActive ? "green" : ""}>
                        {person.isActive ? "Active" : "Inactive"}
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
      {selected && (
        <Resource result={detail}>
          {({ user: person }) => (
            <>
              <BreadcrumbEntity kind="person" label={person.name} />
              <Card
                title="Selected account"
                action={
                  <Button onClick={() => setSelected(null)}>
                    Back to people
                  </Button>
                }
              >
                <p>
                  {person.name} · {person.email} · {humanize(person.role)}
                </p>
                <p>
                  Current station:{" "}
                  {stations.find((s) => s.id === person.stationId)?.name ||
                    (person.stationId
                      ? `Station #${person.stationId}`
                      : "Unassigned")}
                </p>
                <p>Account status: {person.isActive ? "Active" : "Inactive"}</p>
              </Card>
              <UserManagement
                actor={user}
                person={person}
                stations={stations}
                refresh={refresh}
              />
            </>
          )}
        </Resource>
      )}
      {!selected && canCreateEmployee(user) && (
        <Resource result={stationOptions}>
          {() => (
            <AccountForm actor={user} stations={stations} refresh={refresh} />
          )}
        </Resource>
      )}
    </>
  );
}
