import { features } from "./access.js";
export function navigationLabel(path, user) {
  if (path === "/home") return "Dashboard";
  if (path === "/profile") return "My profile";
  if (
    user?.role === "EMPLOYEE" &&
    ["/orders", "/attendance", "/shifts"].includes(path)
  )
    return {
      "/orders": "My orders",
      "/attendance": "My attendance",
      "/shifts": "My shifts",
    }[path];
  if (user?.role === "CUSTOMER" && path === "/orders") return "My orders";
  return (
    features.find((feature) => feature.path === path)?.label ?? "Page not found"
  );
}
export function breadcrumbsFor(pathname, search, user, entities = {}) {
  if (
    !user ||
    [
      "/",
      "/login",
      "/register",
      "/forgot-password",
      "/reset-password",
      "/home",
    ].includes(pathname)
  )
    return [];
  const home = { label: "Dashboard", to: "/home" };
  if (pathname === "/profile") return [home, { label: "My profile" }];
  const path = pathname.startsWith("/orders/") ? "/orders" : pathname;
  const feature = features.find((item) => item.path === path);
  if (!feature) return [home, { label: "Page not found" }];
  if (!feature.show(user)) return [home, { label: "Access unavailable" }];
  const label = navigationLabel(path, user),
    params = new URLSearchParams(search);
  if (pathname.startsWith("/orders/"))
    return [
      home,
      { label, to: "/orders" + search },
      { label: "Order details" },
    ];
  const selected =
    (path === "/people" && params.has("person")) ||
    (["/stations", "/orders", "/reports"].includes(path) &&
      params.has("branch"));
  if (selected)
    return [
      home,
      { label, to: path },
      {
        label:
          entities[path === "/people" ? "person" : "station"] ||
          (path === "/people" ? "Account details" : "Station details"),
      },
    ];
  return [home, { label }];
}

// Filters update the URL without moving focus away from the control being edited.
export function navigationScope(pathname, search) {
  const params = new URLSearchParams(search);
  return `${pathname}:${params.get("branch") || ""}:${params.get("person") || ""}`;
}
