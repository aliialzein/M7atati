const tones = {
  active: "green",
  available: "green",
  completed: "green",
  paid: "green",
  "checked in": "green",
  success: "green",
  pending: "amber",
  "awaiting payment": "amber",
  "awaiting employee assignment": "amber",
  "awaiting online payment": "amber",
  "awaiting cash payment": "amber",
  "payment processing": "amber",
  "payment under review": "amber",
  "payment confirmed": "green",
  "payment failed": "red",
  "in progress": "amber",
  warning: "amber",
  failed: "red",
  critical: "red",
  error: "red",
  expired: "red",
};
export function statusTone(value) {
  return typeof value === "string"
    ? tones[value.trim().toLowerCase().replaceAll("_", " ")] || "neutral"
    : "neutral";
}
export function columnAlignment(label) {
  return /^(quantity|amount|total|price per liter|reference price|orders|volume|liters|count)$/i.test(
    label,
  )
    ? "numeric"
    : undefined;
}

export function focusFormSection(id) {
  const section = document.getElementById(id);
  section?.scrollIntoView({ block: "start", behavior: "auto" });
  section
    ?.querySelector("input,select,textarea")
    ?.focus({ preventScroll: true });
}
