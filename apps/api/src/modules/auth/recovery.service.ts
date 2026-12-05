import { createHash, randomBytes, randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpError } from '../../types/http-error.js';
import { logger } from '../../utils/logger.js';
import { passwordService } from './password.service.js';
import { recoveryConfig } from './recovery.config.js';
import type { RecoveryConfig } from './recovery.config.js';
import { recoveryMail } from './recovery.mail.js';
import type { RecoveryMail } from './recovery.mail.js';
import { recoveryRepository } from './recovery.repository.js';
import type { RecoveryStore } from './recovery.repository.js';

export const RECOVERY_MESSAGE =
  'If an eligible account exists for this email address, password reset instructions will be sent.';
export const recoveryDigest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
export class RecoveryService {
  private accounts = new Map<string, { count: number; until: number }>();
  private jobs = new Set<Promise<void>>();
  constructor(
    private config: RecoveryConfig = recoveryConfig(),
    private store: RecoveryStore = recoveryRepository,
    private mail: RecoveryMail = recoveryMail(config),
    private passwords = passwordService,
    private now = () => new Date(),
  ) {}
  available() {
    return this.config.enabled;
  }
  async forgot(email: string) {
    if (!this.available())
      throw new HttpError(
        'Password recovery is not configured. Contact your administrator.',
        503,
      );
    // Public latency does not await account lookup or mail delivery. Jobs are
    // bounded and volatile, not a durable mail queue; failure is sanitized below.
    const now = this.now(),
      key = recoveryDigest(email),
      at = now.getTime();
    for (const [k, v] of this.accounts)
      if (v.until <= at) this.accounts.delete(k);
    const counter = this.accounts.get(key) ?? {
      count: 0,
      until: at + 15 * 60000,
    };
    if (
      counter.count < this.config.accountLimit &&
      this.jobs.size < 32 &&
      (this.accounts.has(key) || this.accounts.size < 10000)
    ) {
      counter.count++;
      this.accounts.set(key, counter);
      const token = randomBytes(32).toString('hex'),
        digest = recoveryDigest(token),
        expires = new Date(at + this.config.ttlMinutes * 60000);
      const job = this.store
        .issue(email, digest, expires, () => this.mail.send(email, token), now)
        .then(
          () => {},
          (error: unknown) => {
            logger.error(
              'Password recovery delivery or storage failed; no account details recorded',
              { event: 'auth.recovery.delivery_failed', error },
            );
          },
        );
      this.jobs.add(job);
      void job.finally(() => this.jobs.delete(job));
    }
    await delay(150 + randomInt(26));
    return { message: RECOVERY_MESSAGE };
  }
  // Test/drain hook only, never exposed through HTTP and contains no credentials.
  async drain() {
    await Promise.all([...this.jobs]);
  }
  async reset(token: string, password: string) {
    if (!this.available())
      throw new HttpError(
        'Password recovery is not configured. Contact your administrator.',
        503,
      );
    await this.store.redeem(
      recoveryDigest(token),
      await this.passwords.hash(password),
      this.now(),
    );
    logger.info('Password recovery committed', {
      event: 'auth.recovery.reset.succeeded',
    });
    return { message: 'Password reset. Sign in with your new password.' };
  }
}
export const recoveryService = new RecoveryService();
