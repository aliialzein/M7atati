export function registrationError({
  name = "",
  email = "",
  password = "",
  confirmPassword = "",
}) {
  if (!name.trim() || name.trim().length > 128)
    return "Enter a full name of 1 to 128 characters.";
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
    email.trim().length > 254
  )
    return "Enter a valid email address.";
  if (
    password.length < 12 ||
    password.length > 72 ||
    new TextEncoder().encode(password).length > 72 ||
    !/[a-z]/.test(password) ||
    !/[A-Z]/.test(password) ||
    !/[0-9]/.test(password) ||
    !/[^a-zA-Z0-9]/.test(password)
  )
    return "Use 12–72 characters (at most 72 UTF-8 bytes), including uppercase, lowercase, a number and a symbol.";
  return password !== confirmPassword ? "Passwords do not match." : "";
}
