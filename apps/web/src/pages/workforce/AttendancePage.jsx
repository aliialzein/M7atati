import EmployeeAttendance from "../../features/employee/EmployeeAttendance.jsx";
import { employeeScope } from "../../features/employee/useEmployeeResource.js";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { WorkRecords } from "../../features/workforce/WorkRecords.jsx";
import { ManagedStation } from "../../features/stations/ManagedStation.jsx";
import HrWorkRecords from "../../features/workforce/HrWorkRecords.jsx";

export default function AttendancePage() {
  const { user } = useAuth();
  if (user.role === "HR")
    return <HrWorkRecords kind="attendance" key={user.id} />;
  if (user.role === "EMPLOYEE")
    return <EmployeeAttendance key={employeeScope(user)} />;
  if (user.role === "MANAGER")
    return (
      <ManagedStation>
        {(station) => <WorkRecords kind="attendance" station={station} />}
      </ManagedStation>
    );
  return <WorkRecords kind="attendance" />;
}
