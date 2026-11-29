import { env } from '../../config/env.js';
export const STRIPE_API_VERSION = '2026-11-18.endive' as const;
export const STRIPE_SDK_VERSION = '23.2.0';
export function stripeConfig() {
  const enabled = process.env.STRIPE_ENABLED === 'true',
    secret = process.env.STRIPE_SECRET_KEY ?? '',
    webhook = process.env.STRIPE_WEBHOOK_SECRET ?? '',
    frontend = process.env.WEB_APP_URL ?? process.env.STRIPE_FRONTEND_URL ?? '',
    currencies = (process.env.STRIPE_CURRENCIES ?? 'USD')
      .split(',')
      .map((s) => s.trim().toUpperCase());
  let trusted = false;
  try {
    const url = new URL(frontend);
    trusted =
      url.origin === frontend &&
      env.allowedOrigins.includes(frontend) &&
      (url.protocol === 'https:' ||
        (env.nodeEnv !== 'production' &&
          url.protocol === 'http:' &&
          ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)));
  } catch {
    /* Missing configuration keeps startup and cash available. */
  }
  const configured =
    enabled &&
    secret.startsWith('sk_test_') &&
    webhook.startsWith('whsec_') &&
    trusted &&
    currencies.length === 1 &&
    currencies[0] === 'USD';
  return {
    enabled,
    configured,
    secret,
    webhook,
    frontend,
    currencies: ['USD'] as const,
  };
}
export function stripeAvailability() {
  const available = stripeConfig().configured;
  return {
    cashCurrencies: ['USD', 'LBP'],
    card: {
      available,
      currencies: available ? ['USD'] : [],
      reason: available ? null : 'sandbox_not_configured',
    },
  };
}
