import { logger } from '../../utils/logger.js';
import { HttpError } from '../../types/http-error.js';
import {
  authRepository,
  passwordChangeRepository,
  recoveryRepository,
} from './auth.repository.js';
import {
  userProfile,
  type AuthContext,
  type AuthResult,
  type RecoveryStore,
} from './auth.types.js';
import type { LoginInput, RegisterInput } from './auth.validation.js';
import { passwordService } from './password.service.js';
import { tokenService } from './token.service.js';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { recoveryConfig, type RecoveryConfig } from './recovery.config.js';
import { recoveryMail, type RecoveryMail } from './recovery.mail.js';

// Authentication and session lifecycle

export class AuthService {
  constructor(
    private readonly repository = authRepository,
    private readonly passwords = passwordService,
    private readonly tokens = tokenService,
  ) {}

  async register(input: RegisterInput): Promise<AuthResult> {
    const result = await this.repository.createCustomer(
      {
        name: input.name,
        email: input.email,
        passwordHash: await this.passwords.hash(input.password),
      },
      (id, version) => this.tokens.issue(id, undefined, version),
    );
    logger.info('Customer registered', {
      event: 'auth.register.succeeded',
      userId: result.user.id,
    });
    return { user: userProfile(result.user), tokens: result.tokens };
  }

  async login(input: LoginInput): Promise<AuthResult> {
    const user = await this.repository.findUserByEmail(input.email);
    const valid = await this.passwords.verify(
      input.password,
      user?.passwordHash,
    );
    if (!user || !valid || !user.isActive) {
      logger.warn('Login rejected', {
        event: 'auth.login.rejected',
        reason: 'INVALID_CREDENTIALS',
      });
      throw new HttpError('Invalid credentials', 401);
    }
    const tokens = this.tokens.issue(user.id, undefined, user.tokenVersion);
    await this.repository.createSession(user.id, tokens);
    logger.info('Login succeeded', {
      event: 'auth.login.succeeded',
      userId: user.id,
    });
    return { user: userProfile(user), tokens };
  }

  async refresh(token: string | undefined): Promise<AuthResult> {
    const { userId, sessionId, tokenVersion } =
      this.tokens.verifyRefresh(token);
    const session = await this.repository.findSession(sessionId);
    const oldHash = this.tokens.hash(token!);
    if (
      !session ||
      session.userId !== userId ||
      session.revokedAt ||
      session.expiresAt <= new Date() ||
      session.tokenHash !== oldHash ||
      !session.user.isActive ||
      session.user.tokenVersion !== tokenVersion
    ) {
      throw new HttpError('Unauthenticated', 401);
    }
    const tokens = this.tokens.issue(userId, sessionId, tokenVersion);
    if (!(await this.repository.rotateSession(userId, oldHash, tokens))) {
      throw new HttpError('Unauthenticated', 401);
    }
    logger.debug('Session refreshed', {
      event: 'auth.refresh.succeeded',
      userId,
    });
    return { user: userProfile(session.user), tokens };
  }

  async logout(token: string | undefined): Promise<void> {
    let session;
    try {
      session = this.tokens.verifyRefresh(token);
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 401) return;
      throw error;
    }
    await this.repository.revokeSession(session.sessionId, session.userId);
    logger.info('Session revocation completed', {
      event: 'auth.logout.succeeded',
      userId: session.userId,
    });
  }

  async authenticate(token: string | undefined): Promise<AuthContext> {
    const { userId, tokenVersion } = this.tokens.verifyAccess(token);
    const user = await this.repository.findUserById(userId);
    if (!user?.isActive || user.tokenVersion !== tokenVersion)
      throw new HttpError('Unauthenticated', 401);
    const profile = userProfile(user);
    return {
      user: profile,
      permissions: [...profile.permissions],
    };
  }
}

export const authService = new AuthService();

// Password management

export class PasswordChangeService {
  constructor(
    private repository = passwordChangeRepository,
    private passwords = passwordService,
  ) {}
  async change(
    context: AuthContext,
    currentPassword: string,
    newPassword: string,
  ) {
    const user = await this.repository.find(context.user.id);
    if (!user?.isActive) throw new HttpError('Unauthenticated', 401);
    if (!(await this.passwords.verify(currentPassword, user.passwordHash)))
      throw new HttpError('Current password is incorrect', 400);
    if (currentPassword === newPassword)
      throw new HttpError(
        'Choose a password different from your current password',
        400,
      );
    await this.repository.replace(
      user.id,
      user.passwordHash,
      user.tokenVersion,
      await this.passwords.hash(newPassword),
    );
    logger.info('Password changed and sessions revoked', {
      event: 'auth.password_change.succeeded',
      userId: user.id,
    });
    return { message: 'Password changed. Sign in with your new password.' };
  }
}
export const passwordChangeService = new PasswordChangeService();

// Password recovery operations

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
