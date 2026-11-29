import { recoveryPasswordError } from "./recovery.js";
export function passwordChangeError({
  currentPassword = "",
  newPassword = "",
  confirmPassword = "",
}) {
  if (!currentPassword || new TextEncoder().encode(currentPassword).length > 72)
    return "Enter your current password (at most 72 UTF-8 bytes).";
  if (currentPassword === newPassword)
    return "Choose a password different from your current password.";
  return recoveryPasswordError(newPassword, confirmPassword);
}
