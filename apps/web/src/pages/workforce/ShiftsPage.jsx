import EmployeeShifts from "../../features/employee/EmployeeShifts.jsx";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { employeeScope } from "../../features/employee/useEmployeeResource.js";
import { WorkRecords } from "../../features/workforce/WorkRecords.jsx";
import HrWorkRecords from "../../features/workforce/HrWorkRecords.jsx";

export default function ShiftsPage() {
  const { user } = useAuth();
  if (user.role === "HR") return <HrWorkRecords kind="shifts" key={user.id} />;
  if (user.role === "EMPLOYEE")
    return <EmployeeShifts key={employeeScope(user)} />;
  return <WorkRecords kind="shifts" />;
}
