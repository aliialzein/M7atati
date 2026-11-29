import type { RecoveryConfig } from './recovery.config.js';
export interface RecoveryMail {
  send(to: string, token: string): Promise<void>;
}
// Small HTTPS JSON mail-relay adapter, no provider SDK or new dependency.
// Production requires a separately configured, approved relay implementing this contract.
export function recoveryMail(config: RecoveryConfig): RecoveryMail {
  return {
    async send(to, token) {
      const url = new URL(config.url);
      url.hash = new URLSearchParams({ token }).toString();
      const response = await fetch(config.mailUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.key}`,
        },
        body: JSON.stringify({
          from: config.from,
          to,
          subject: 'Reset your M7atati password',
          text: `A password reset was requested for your M7atati account. This link expires in ${config.ttlMinutes} minutes and can be used once:\n${url}\nIf you did not request this, ignore this email.`,
        }),
      });
      if (!response.ok) throw new Error('Recovery mail delivery failed');
      await response.body?.cancel();
    },
  };
}
