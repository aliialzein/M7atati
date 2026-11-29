import { env } from '../../config/env.js';

function integer(name: string, fallback: number, max: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new Error(`${name} is invalid`);
  return value;
}
export function recoveryConfig() {
  const flag = process.env.PASSWORD_RECOVERY_ENABLED ?? 'false';
  if (!['true', 'false'].includes(flag))
    throw new Error('PASSWORD_RECOVERY_ENABLED must be true or false');
  const enabled = flag === 'true',
    url = process.env.PASSWORD_RESET_URL ?? '',
    mailUrl = process.env.PASSWORD_RESET_MAIL_URL ?? '',
    from = process.env.PASSWORD_RESET_FROM ?? '',
    key = process.env.PASSWORD_RESET_MAIL_KEY ?? '';
  if (enabled) {
    for (const [name, value] of [
      ['PASSWORD_RESET_URL', url],
      ['PASSWORD_RESET_MAIL_URL', mailUrl],
    ]) {
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new Error(`${name} must be a trusted URL`);
      }
      if (
        parsed.username ||
        parsed.password ||
        parsed.hash ||
        parsed.search ||
        (parsed.protocol !== 'https:' &&
          !(
            env.nodeEnv !== 'production' &&
            parsed.protocol === 'http:' &&
            ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
          ))
      )
        throw new Error(
          `${name} requires HTTPS (loopback HTTP only outside production)`,
        );
      if (
        name === 'PASSWORD_RESET_URL' &&
        (!env.allowedOrigins.includes(parsed.origin) ||
          parsed.pathname !== '/reset-password')
      )
        throw new Error(
          'PASSWORD_RESET_URL must use an allowed frontend origin and /reset-password',
        );
    }
    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from) ||
      !key.trim() ||
      /[\r\n]/.test(key)
    )
      throw new Error('Password recovery mail sender/key is not configured');
  }
  return {
    enabled,
    url,
    mailUrl,
    from,
    key,
    ttlMinutes: integer('PASSWORD_RESET_TTL_MINUTES', 15, 60),
    ipLimit: integer('PASSWORD_RESET_IP_LIMIT', 10, 100),
    accountLimit: integer('PASSWORD_RESET_ACCOUNT_LIMIT', 3, 20),
  };
}
export type RecoveryConfig = ReturnType<typeof recoveryConfig>;
