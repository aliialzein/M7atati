import { useState } from "react";
import { query } from "../../api/client.js";
import { useResource } from "../../api/hooks.js";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { canCreateEmployee } from "../../app/access.js";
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
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [stationId, setStationId] = useState("");
  const [selected, setSelected] = useState(null);
  const result = useResource(
    query("/users", {
      search,
      page,
      isActive: status,
      ...(user.role === "HR" ? { role: "EMPLOYEE", stationId } : {}),
    }),
    { scope: String(user.id) },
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
      />
      <Card title="People directory">
        <form
          className="filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setSearch(text.trim());
          }}
        >
          <Field label="Name or email">
            <input
              type="search"
              value={text}
              maxLength={128}
              onChange={(event) => setText(event.target.value)}
            />
          </Field>
          <Button type="submit">Search</Button>
          {user.role === "HR" && (
            <Field label="Station filter">
              <input
                type="number"
                min="1"
                max="2147483647"
                value={stationId}
                onChange={(e) => {
                  setStationId(e.target.value);
                  setPage(1);
                }}
                placeholder="All station IDs"
              />
            </Field>
          )}
          {["MANAGER", "HR"].includes(user.role) && (
            <>
              <Field label="Status">
                <select
                  value={status}
                  onChange={(event) => {
                    setStatus(event.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">All statuses</option>
                  <option value="true">Active</option>
                  <option value="false">Inactive</option>
                </select>
              </Field>
              <Button
                onClick={() => {
                  setText("");
                  setSearch("");
                  setStatus("");
                  setStationId("");
                  setPage(1);
                  result.reload();
                }}
              >
                Reset
              </Button>
            </>
          )}
        </form>
        <Resource result={result}>
          {({ users, pagination }) => (
            <>
              <Table
                columns={["Name", "Email", "Role", "Station", "Status"]}
                rows={users.map((person) => ({
                  id: person.id,
                  cells: [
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
      {selected && (
        <Resource result={detail}>
          {({ user: person }) => (
            <>
              <Card
                title="Selected account"
                action={
                  <Button onClick={() => setSelected(null)}>
                    Clear selection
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
      {canCreateEmployee(user) && (
        <Resource result={stationOptions}>
          {() => (
            <AccountForm actor={user} stations={stations} refresh={refresh} />
          )}
        </Resource>
      )}
    </>
  );
}
