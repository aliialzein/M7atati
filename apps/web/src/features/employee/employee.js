const zone = "Asia/Beirut";
export const employeeTime = (value) =>
  value
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value)) + " (Asia/Beirut)"
    : "Unavailable";
export const beirutDate = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
export function moveDate(value, days) {
  const date = new Date(value + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
export function currentWeek(now = new Date()) {
  const date = beirutDate(now);
  return moveDate(date, -((new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7));
}
export const canComplete = (order, user) =>
  order.status === "IN_PROGRESS" &&
  order.assignedEmployeeId === user.id &&
  user.permissions.includes("orders.update");
export function actionMessage(error) {
  return error.status === 409
    ? "This record changed or is no longer available. The latest data has been requested. " +
        error.message
    : error.message;
}
// One logical check-in keeps its UUID through response loss and page reload.
// Only a request UUID is stored here, never credentials or authentication state.
export function checkInRequest(storage, employeeId) {
  const key = `employee-check-in:${employeeId}`;
  return {
    id() {
      let id = storage.getItem(key);
      if (!id) {
        id = crypto.randomUUID();
        storage.setItem(key, id);
      }
      return id;
    },
    clear() {
      storage.removeItem(key);
    },
  };
}
