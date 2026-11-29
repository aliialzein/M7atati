import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { Card, Title } from "../../components/ui.jsx";
import { dashboardRole } from "../../app/access.js";
import ChangePassword from "../../features/auth/ChangePassword.jsx";

export default function ProfilePage() {
  const { user } = useAuth();
  return (
    <>
      <Title
        title="My profile"
        description="Account information from the server."
      />
      <Card title="Account details">
        <dl className="details">
          <div>
            <dt>Full name</dt>
            <dd>{user.name}</dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>{user.email}</dd>
          </div>
          <div>
            <dt>Role</dt>
            <dd>{dashboardRole(user)}</dd>
          </div>
          <div>
            <dt>
              {["ADMIN", "MANAGER"].includes(user.role)
                ? "Branch access"
                : "Data access"}
            </dt>
            <dd>
              {{
                ADMIN: "All branches",
                MANAGER: "Your assigned branch",
                HR: "Employee directory",
                CUSTOMER: "Your own orders",
              }[user.role] ||
                `Assigned station: ${user.stationId ?? "Unassigned"}`}
            </dd>
          </div>
        </dl>
      </Card>
      <ChangePassword key={user.id} />
    </>
  );
}
