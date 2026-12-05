import {
  RecoveryService,
  RECOVERY_MESSAGE,
  recoveryDigest,
} from '../../src/modules/auth/recovery.service.js';
import type { RecoveryStore } from '../../src/modules/auth/recovery.repository.js';
import type { RecoveryConfig } from '../../src/modules/auth/recovery.config.js';
import { recoveryConfig } from '../../src/modules/auth/recovery.config.js';
import { recoveryMail } from '../../src/modules/auth/recovery.mail.js';
import { passwordService } from '../../src/modules/auth/password.service.js';
import {
  forgotPasswordSchema,
  resetPasswordSchema,
} from '../../src/modules/auth/auth.validation.js';
import { HttpError } from '../../src/types/http-error.js';
import { prisma } from '../../src/database/prisma.js';
import { recoveryRepository } from '../../src/modules/auth/recovery.repository.js';
jest.mock('../../src/database/prisma.js', () => ({
  prisma: { $transaction: jest.fn() },
}));
jest.mock('../../src/utils/logger.js', () => ({
  logger: {
    warn: jest.fn(),
    error: jest.fn(),
    log: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  },
}));
const config: RecoveryConfig = {
  enabled: true,
  url: 'https://frontend.example/reset-password',
  mailUrl: 'https://relay.example/send',
  from: 'reset@example.com',
  key: 'test-only-key',
  ttlMinutes: 15,
  ipLimit: 10,
  accountLimit: 3,
};
type State = {
  active: boolean;
  role: string;
  stationId: number | null;
  passwordHash: string;
  version: number;
  sessions: number;
  digest?: string;
  expires?: Date;
  created?: Date;
  consumed?: boolean;
};
class Store implements RecoveryStore {
  state: State = {
    active: true,
    role: 'CUSTOMER',
    stationId: null,
    passwordHash: 'before',
    version: 0,
    sessions: 2,
  };
  fail = false;
  tail = Promise.resolve();
  async locked<T>(fn: () => Promise<T>) {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise((r) => {
      release = r;
    });
    await previous;
    const before = { ...this.state };
    try {
      return await fn();
    } catch (e) {
      this.state = before;
      throw e;
    } finally {
      release();
    }
  }
  async issue(
    email: string,
    digest: string,
    expires: Date,
    send: () => Promise<void>,
    now: Date,
  ) {
    return this.locked(async () => {
      if (email !== 'eligible@example.com' || !this.state.active) return false;
      if (this.state.created && +now - +this.state.created < 60000)
        return false;
      Object.assign(this.state, {
        digest,
        expires,
        created: now,
        consumed: false,
      });
      await send();
      return true;
    });
  }
  async redeem(digest: string, passwordHash: string, now: Date) {
    return this.locked(async () => {
      if (
        !this.state.active ||
        this.state.digest !== digest ||
        this.state.consumed ||
        !this.state.expires ||
        this.state.expires <= now
      )
        throw new HttpError(
          'Invalid or expired recovery link. Request a new link.',
          400,
        );
      Object.assign(this.state, {
        consumed: true,
        passwordHash,
        version: this.state.version + 1,
        sessions: 0,
      });
      if (this.fail) throw Error('transaction failure');
    });
  }
}
let store: Store,
  service: RecoveryService,
  tokens: string[],
  clock: number,
  mailFails: boolean;
beforeEach(() => {
  store = new Store();
  tokens = [];
  clock = Date.parse('2030-01-01T00:00:00Z');
  mailFails = false;
  service = new RecoveryService(
    config,
    store,
    {
      send: async (_to, token) => {
        if (mailFails) throw Error('private relay failure');
        tokens.push(token);
      },
    },
    { hash: async () => 'changed-hash', verify: async () => false },
    () => new Date(clock),
  );
});
async function issue(email = 'eligible@example.com') {
  const response = await service.forgot(email);
  await service.drain();
  return response;
}
it('normalizes request email and rejects role or token injection', () => {
  expect(
    forgotPasswordSchema.parse({ email: ' Eligible@Example.com ' }).email,
  ).toBe('eligible@example.com');
  expect(
    forgotPasswordSchema.safeParse({
      email: 'eligible@example.com',
      role: 'ADMIN',
    }).success,
  ).toBe(false);
  expect(forgotPasswordSchema.safeParse({ email: 'bad' }).success).toBe(false);
});
it('uses a random opaque256-bit credential with digest-only storage and15-minute expiry', async () => {
  expect(await issue()).toEqual({ message: RECOVERY_MESSAGE });
  expect(/^[0-9a-f]{64}$/.test(tokens[0])).toBe(true);
  expect(store.state.digest === tokens[0]).toBe(false);
  expect(store.state.digest === recoveryDigest(tokens[0])).toBe(true);
  expect(+store.state.expires! - clock).toBe(900000);
  expect(store.state.passwordHash).toBe('before');
  expect(store.state.sessions).toBe(2);
});
it.each(['unknown@example.com', 'inactive'])(
  'returns identical public response for %s without delivery',
  async (email) => {
    if (email === 'inactive') {
      store.state.active = false;
      email = 'eligible@example.com';
    }
    expect(await issue(email)).toEqual({ message: RECOVERY_MESSAGE });
    expect(tokens.length).toBe(0);
    expect(store.state.passwordHash).toBe('before');
  },
);
it('suppresses repeated and concurrent email deliveries', async () => {
  await Promise.all([
    service.forgot('eligible@example.com'),
    service.forgot('eligible@example.com'),
  ]);
  await service.drain();
  expect(tokens.length).toBe(1);
  expect(await issue()).toEqual({ message: RECOVERY_MESSAGE });
  expect(tokens.length).toBe(1);
});
it('limits normalized account requests even after cooldown', async () => {
  for (let i = 0; i < 5; i++) {
    await issue();
    clock += 61000;
  }
  expect(tokens.length).toBe(3);
});
it('delivery failure is generic and rollback preserves the prior outstanding credential', async () => {
  await issue();
  const prior = store.state.digest;
  clock += 61000;
  mailFails = true;
  expect(await issue()).toEqual({ message: RECOVERY_MESSAGE });
  expect(store.state.digest === prior).toBe(true);
  expect(store.state.passwordHash).toBe('before');
});
it('successful reissue invalidates the preceding link', async () => {
  await issue();
  const first = tokens[0];
  clock += 61000;
  await issue();
  expect(tokens[0] === tokens[1]).toBe(false);
  await expect(
    service.reset(first, 'Unused!Password123'),
  ).rejects.toMatchObject({ statusCode: 400 });
  await expect(
    service.reset(tokens[1], 'New!Password123'),
  ).resolves.toMatchObject({ message: expect.stringContaining('Sign in') });
});
it.each(['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE', 'SECURITY', 'CUSTOMER'])(
  'resets an active %s without changing role/station',
  async (role) => {
    store.state.role = role;
    store.state.stationId = ['EMPLOYEE', 'SECURITY'].includes(role) ? 42 : null;
    const before = { role, stationId: store.state.stationId };
    await issue();
    await service.reset(tokens[0], 'New!Password123');
    expect({
      role: store.state.role,
      stationId: store.state.stationId,
    }).toEqual(before);
    expect(store.state.version).toBe(1);
    expect(store.state.sessions).toBe(0);
    expect(store.state.consumed).toBe(true);
  },
);
it.each(['invalid', 'expired', 'used', 'inactive'])(
  'rejects %s credential with no new effects',
  async (kind) => {
    await issue();
    let token = tokens[0];
    if (kind === 'invalid') token = 'a'.repeat(64);
    if (kind === 'expired') clock += 900000;
    if (kind === 'used') await service.reset(token, 'New!Password123');
    if (kind === 'inactive') store.state.active = false;
    const before = { ...store.state };
    await expect(
      service.reset(token, 'Other!Password123'),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(store.state).toEqual(before);
  },
);
it('concurrent redemption commits exactly once', async () => {
  await issue();
  const rs = await Promise.allSettled([
    service.reset(tokens[0], 'New!Password123'),
    service.reset(tokens[0], 'New!Password123'),
  ]);
  expect(rs.filter((r) => r.status === 'fulfilled').length).toBe(1);
  expect(store.state.version).toBe(1);
});
it('transaction failure rolls back consumption, password and session changes', async () => {
  await issue();
  const before = { ...store.state };
  store.fail = true;
  await expect(service.reset(tokens[0], 'New!Password123')).rejects.toThrow(
    'transaction failure',
  );
  expect(store.state).toEqual(before);
  store.fail = false;
  await service.reset(tokens[0], 'New!Password123');
  expect(store.state.version).toBe(1);
});
it.each([
  'short',
  'alllowercase123!',
  'ALLUPPERCASE123!',
  'NoNumbersHere!',
  'NoSymbolHere123',
  'é'.repeat(36) + 'Aa1!',
])('rejects a password outside existing policy', (password) => {
  expect(
    resetPasswordSchema.safeParse({ token: 'a'.repeat(64), password }).success,
  ).toBe(false);
});
it('existing password hasher produces a verifiable cost12 salt hash', async () => {
  const password = 'Only-in-tests!123';
  const hash = await passwordService.hash(password);
  expect(hash !== password).toBe(true);
  expect(hash.startsWith('$2a$12$') || hash.startsWith('$2b$12$')).toBe(true);
  expect(await passwordService.verify(password, hash)).toBe(true);
  expect(await passwordService.verify('Wrong!Password123', hash)).toBe(false);
});
it('disabled recovery is explicit and cannot write', async () => {
  const disabled = new RecoveryService({ ...config, enabled: false }, store, {
    send: async () => {
      throw Error('must not send');
    },
  });
  await expect(disabled.forgot('eligible@example.com')).rejects.toMatchObject({
    statusCode: 503,
  });
  await expect(
    disabled.reset('a'.repeat(64), 'New!Password123'),
  ).rejects.toMatchObject({ statusCode: 503 });
  expect(store.state.digest).toBeUndefined();
});
it('trusted transport uses configured URL and fragment without following redirects', async () => {
  const original = global.fetch;
  let requestBody: { text: string; to: string } | undefined;
  global.fetch = jest.fn(async (_url, options) => {
    expect(options?.redirect).toBe('error');
    requestBody = JSON.parse(String(options?.body));
    return { ok: true, body: { cancel: async () => {} } } as Response;
  });
  try {
    await recoveryMail(config).send('eligible@example.com', 'a'.repeat(64));
    expect(
      requestBody!.text.includes(
        'https://frontend.example/reset-password#token=',
      ),
    ).toBe(true);
    expect(requestBody!.to).toBe('eligible@example.com');
  } finally {
    global.fetch = original;
  }
});
it('enabled configuration refuses untrusted URL/credentials and invalid security policy', () => {
  const before = { ...process.env };
  try {
    process.env.PASSWORD_RECOVERY_ENABLED = 'true';
    process.env.PASSWORD_RESET_URL = 'https://attacker.example/reset-password';
    process.env.PASSWORD_RESET_MAIL_URL = 'https://relay.example/send';
    expect(() => recoveryConfig()).toThrow();
    process.env.PASSWORD_RECOVERY_ENABLED = 'false';
    process.env.PASSWORD_RESET_TTL_MINUTES = '0';
    expect(() => recoveryConfig()).toThrow();
  } finally {
    process.env = before;
  }
});
it('production redemption repository conditionally consumes before password/version and refresh revocation in one transaction', async () => {
  const tx = {
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([{ user_id: 42 }])
      .mockResolvedValueOnce([{ is_active: true }]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: { update: jest.fn() },
    refreshSession: { updateMany: jest.fn() },
  };
  (prisma.$transaction as jest.Mock).mockImplementation((fn) => fn(tx));
  await recoveryRepository.redeem(
    'a'.repeat(64),
    'hashed-only',
    new Date(clock),
  );
  expect(tx.$executeRaw.mock.calls[0][0].join('')).toContain(
    'expires_at>clock_timestamp()',
  );
  expect(tx.user.update).toHaveBeenCalledWith({
    where: { id: 42 },
    data: { passwordHash: 'hashed-only', tokenVersion: { increment: 1 } },
  });
  expect(tx.refreshSession.updateMany).toHaveBeenCalledWith({
    where: { userId: 42, revokedAt: null },
    data: { revokedAt: new Date(clock) },
  });
  expect(tx.user.update.mock.invocationCallOrder[0]).toBeGreaterThan(
    tx.$executeRaw.mock.invocationCallOrder[0],
  );
});
it('production repository lost-consumption race cannot update password or sessions', async () => {
  const tx = {
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([{ user_id: 42 }])
      .mockResolvedValueOnce([{ is_active: true }]),
    $executeRaw: jest.fn().mockResolvedValue(0),
    user: { update: jest.fn() },
    refreshSession: { updateMany: jest.fn() },
  };
  (prisma.$transaction as jest.Mock).mockImplementation((fn) => fn(tx));
  await expect(
    recoveryRepository.redeem('a'.repeat(64), 'hashed-only', new Date(clock)),
  ).rejects.toMatchObject({ statusCode: 400 });
  expect(tx.user.update).not.toHaveBeenCalled();
  expect(tx.refreshSession.updateMany).not.toHaveBeenCalled();
});
it('production issuance repository propagates delivery failure out of the existing bounded transaction', async () => {
  const tx = {
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([{ id: 42, is_active: true }])
      .mockResolvedValueOnce([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  (prisma.$transaction as jest.Mock).mockImplementation((fn) => fn(tx));
  await expect(
    recoveryRepository.issue(
      'eligible@example.com',
      'a'.repeat(64),
      new Date(clock + 900000),
      async () => {
        throw Error('transport refused');
      },
      new Date(clock),
    ),
  ).rejects.toThrow('transport refused');
  expect(prisma.$transaction).toHaveBeenLastCalledWith(expect.any(Function), {
    timeout: 10000,
  });
  expect(tx.$executeRaw.mock.calls[0][0].join('')).toContain(
    'ON CONFLICT(user_id)',
  );
});
