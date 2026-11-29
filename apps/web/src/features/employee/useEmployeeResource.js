import { useEffect } from "react";
import { useResource } from "../../api/hooks.js";
import { useAuth } from "../auth/AuthProvider.jsx";

export const employeeScope = (user) =>
  `${user.id}:${user.stationId}:${user.permissions.join(",")}`;
export function useEmployeeResource(path) {
  const { user } = useAuth();
  const result = useResource(path, { scope: employeeScope(user) });
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") result.reload();
    };
    const timer = setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [result.reload]);
  return result;
}
