export const customerStatuses = [
  "AWAITING_PAYMENT",
  "PENDING",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
];
export const statusLabel = (status) =>
  ({
    AWAITING_PAYMENT: "Awaiting cash payment",
    PENDING: "Pending fulfillment",
    IN_PROGRESS: "Allocated for fulfillment",
    COMPLETED: "Completed",
    CANCELLED: "Cancelled",
  })[status] || "Unavailable";
export const activeOrder = (status) =>
  ["AWAITING_PAYMENT", "PENDING", "IN_PROGRESS"].includes(status);
export const mayCancel = (order, user) =>
  order.canCancel === true && user.permissions.includes("orders.cancel");
export const eventTime = (events, status) =>
  [...(events || [])].reverse().find((event) => event.toStatus === status)
    ?.createdAt;
