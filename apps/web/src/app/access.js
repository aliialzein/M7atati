export const has = (user, ...keys) =>
  keys.every((key) => user?.permissions?.includes(key));
const inRole = (user, ...roles) => roles.includes(user?.role);
export const supportedRoles = [
  "ADMIN",
  "HR",
  "MANAGER",
  "EMPLOYEE",
  "SECURITY",
  "CUSTOMER",
];
export const isDashboardUser = (user) => supportedRoles.includes(user?.role);
export const dashboardHome = () => "/home";
export const canCreateEmployee = (user) =>
  inRole(user, "ADMIN", "HR") && has(user, "users.create");
export const canManageEmployee = (user) =>
  inRole(user, "ADMIN") && has(user, "users.update");
export const assignableRoles = (user, operation = "create") =>
  !has(user, `users.${operation}`)
    ? []
    : user.role === "ADMIN"
      ? ["MANAGER", "EMPLOYEE", "HR", "SECURITY"]
      : user.role === "HR" && operation === "create"
        ? ["EMPLOYEE"]
        : [];
export const dashboardRole = (user) =>
  ({
    ADMIN: "General CEO",
    MANAGER: "Station Manager",
    HR: "HR",
    EMPLOYEE: "Employee",
    SECURITY: "Security",
    CUSTOMER: "Customer",
  })[user.role];
export const branchPath = (user, stationId) =>
  `/${user.role === "ADMIN" ? "admin" : "manager"}/stations/${stationId}`;

const canReadStationData = (user, ...permissions) =>
  inRole(user, "ADMIN", "MANAGER") &&
  has(
    user,
    ...permissions,
    ...(user.role === "ADMIN" ? ["stations.read"] : []),
  );

export const features = [
  {
    path: "/order-fuel",
    label: "Order Fuel",
    text: "Review a fuel quote and place an order.",
    icon: "fuel",
    show: (u) => inRole(u, "CUSTOMER") && has(u, "orders.create"),
  },
  {
    path: "/orders",
    label: "Orders",
    text: "Track or manage fuel orders.",
    icon: "orders",
    show: (u) =>
      (inRole(u, "CUSTOMER") && has(u, "orders.read")) ||
      canReadStationData(u, "orders.read") ||
      (inRole(u, "EMPLOYEE") && has(u, "orders.read")),
  },
  {
    path: "/attendance",
    label: "Attendance",
    text: "View clock-in and clock-out records.",
    icon: "team",
    show: (u) =>
      inRole(u, "ADMIN", "MANAGER", "HR", "EMPLOYEE") &&
      has(u, "attendance.read"),
  },
  {
    path: "/shifts",
    label: "Shifts",
    text: "Review scheduled shifts.",
    icon: "team",
    show: (u) =>
      inRole(u, "ADMIN", "HR", "MANAGER", "EMPLOYEE") && has(u, "shifts.read"),
  },
  {
    path: "/reports",
    label: "Analytics",
    text: "Review station orders and attendance totals.",
    icon: "reports",
    show: (u) =>
      canReadStationData(u, "reports.read", "attendance.read", "orders.read"),
  },
  {
    path: "/people",
    label: "People",
    text: "View and manage staff accounts.",
    icon: "team",
    show: (u) => inRole(u, "ADMIN", "MANAGER", "HR") && has(u, "users.read"),
  },
  {
    path: "/stations",
    label: "Stations",
    text: "View branch details, manager assignments, and pump availability.",
    icon: "settings",
    show: (u) =>
      (inRole(u, "ADMIN") && has(u, "stations.read")) || inRole(u, "MANAGER"),
  },
  {
    path: "/fuel",
    label: "Fuel prices",
    text: "View reference prices and manage selling tariffs.",
    icon: "fuel",
    show: (u) => inRole(u, "ADMIN") && has(u, "pricing.read"),
  },
];
