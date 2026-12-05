import EmployeeShifts from "../../features/employee/EmployeeShifts.jsx";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { employeeScope } from "../../features/employee/useEmployeeResource.js";
import ShiftSchedule from "../../features/workforce/ShiftSchedule.jsx";

export default function ShiftsPage() {
  const { user } = useAuth();
  if (user.role === "EMPLOYEE")
    return <EmployeeShifts key={employeeScope(user)} />;
  return <ShiftSchedule key={user.id} />;
}
