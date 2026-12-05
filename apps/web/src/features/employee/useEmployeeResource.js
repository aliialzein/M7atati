import { useResource } from "../../api/hooks.js";
import { useAuth } from "../auth/AuthProvider.jsx";
import { useCustomerRefresh } from "../customer/useCustomerRefresh.js";
export const employeeScope = (user) =>
  `${user.id}:${user.stationId}:${user.permissions.join(",")}`;
export function useEmployeeResource(path) {
  const { user } = useAuth();
  const result = useResource(path, { scope: employeeScope(user) });
  useCustomerRefresh(result, {
    enabled: !!path,
    poll: true,
    intervalMs: 15000,
  });
  return result;
}
