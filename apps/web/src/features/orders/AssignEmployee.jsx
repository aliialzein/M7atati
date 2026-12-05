import { useState } from "react";
import { api } from "../../api/client.js";
import { useResource } from "../../api/hooks.js";
import { Button, Card, Field, Resource } from "../../components/ui.jsx";
export function AssignEmployee({ stationId, url, action, update }) {
  const [employeeId, setEmployeeId] = useState("");
  const choices = useResource(`/manager/stations/${stationId}/order-employees`);
  return (
    <Card title="Assign employee">
      <Resource result={choices}>
        {({ employees }) => {
          const eligible = employees.filter((e) => e.eligible);
          return eligible.length ? (
            <form
              className="filters"
              onSubmit={(event) => {
                event.preventDefault();
                action.run(async () => {
                  await api(url + "/assign", {
                    method: "POST",
                    body: { employeeId: Number(employeeId) },
                  });
                  update();
                }, "Order assigned successfully.");
              }}
            >
              <Field label="Employee to assign">
                <select
                  required
                  value={employeeId}
                  disabled={action.pending}
                  onChange={(e) => setEmployeeId(e.target.value)}
                >
                  <option value="">Select employee</option>
                  {eligible.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Button
                type="submit"
                primary
                pending={action.pending}
                disabled={!employeeId || action.pending}
              >
                Assign employee
              </Button>
            </form>
          ) : (
            <p>No eligible employees are available at this station.</p>
          );
        }}
      </Resource>
    </Card>
  );
}
