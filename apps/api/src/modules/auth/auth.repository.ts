import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../database/prisma.js';
import { HttpError } from '../../types/http-error.js';
import {
  type AuthUser,
  type TokenPair,
  type RecoveryStore,
} from './auth.types.js';
import { randomUUID } from 'node:crypto';

const userSelect = {
  id: true,
  name: true,
  email: true,
  passwordHash: true,
  isActive: true,
  tokenVersion: true,
  stationId: true,
  role: {
    select: {
      name: true,
      permissions: {
        select: { permission: { select: { key: true } } },
      },
    },
  },
} satisfies Prisma.UserSelect;

function sessionData(userId: number, tokens: TokenPair) {
  return {
    id: tokens.sessionId,
    userId,
    tokenHash: tokens.tokenHash,
    expiresAt: tokens.expiresAt,
  };
}

export const authRepository = {
  findUserByEmail(email: string) {
    return prisma.user.findUnique({ where: { email }, select: userSelect });
  },
  findUserById(id: number) {
    return prisma.user.findUnique({ where: { id }, select: userSelect });
  },
  async createCustomer(
    input: { name: string; email: string; passwordHash: string },
    issueTokens: (userId: number, tokenVersion: number) => TokenPair,
  ): Promise<{ user: AuthUser; tokens: TokenPair }> {
    try {
      return await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { ...input, role: { connect: { name: 'CUSTOMER' } } },
          select: userSelect,
        });
        const tokens = issueTokens(user.id, user.tokenVersion);
        await tx.refreshSession.create({ data: sessionData(user.id, tokens) });
        return { user, tokens };
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        throw new HttpError('Email already registered', 409, { cause: error });
      }
      throw error;
    }
  },
  createSession(userId: number, tokens: TokenPair) {
    return prisma.refreshSession.create({ data: sessionData(userId, tokens) });
  },
  findSession(id: string) {
    return prisma.refreshSession.findUnique({
      where: { id },
      include: { user: { select: userSelect } },
    });
  },
  async rotateSession(
    userId: number,
    oldHash: string,
    tokens: TokenPair,
  ): Promise<boolean> {
    const now = new Date();
    // Compare-and-swap: only one request holding the current hash can consume it.
    const result = await prisma.refreshSession.updateMany({
      where: {
        id: tokens.sessionId,
        userId,
        tokenHash: oldHash,
        revokedAt: null,
        expiresAt: { gt: now },
        user: { isActive: true, tokenVersion: tokens.tokenVersion },
      },
      data: {
        tokenHash: tokens.tokenHash,
        expiresAt: tokens.expiresAt,
        lastUsedAt: now,
      },
    });
    return result.count === 1;
  },
  revokeSession(id: string, userId: number) {
    return prisma.refreshSession.updateMany({
      where: { id, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  },
};

// Password replacement and session revocation

export const passwordChangeRepository = {
  find: authRepository.findUserById,
  async replace(
    id: number,
    expectedHash: string,
    version: number,
    passwordHash: string,
  ) {
    return prisma.$transaction(async (tx) => {
      // Recovery/transfer/deactivation use this same account-row lock.
      await tx.$queryRaw`SELECT id FROM users WHERE id=${id} FOR UPDATE`;
      const changed = await tx.user.updateMany({
        where: {
          id,
          isActive: true,
          passwordHash: expectedHash,
          tokenVersion: version,
        },
        data: { passwordHash, tokenVersion: { increment: 1 } },
      });
      if (changed.count !== 1)
        throw new HttpError(
          'Account security state changed. Sign in again before retrying.',
          409,
        );
      const now = new Date();
      await tx.refreshSession.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.passwordRecovery.updateMany({
        where: { userId: id, consumedAt: null },
        data: { consumedAt: now },
      });
    });
  },
};

// Password recovery persistence

const invalid = () =>
  new HttpError('Invalid or expired recovery link. Request a new link.', 400);
export const recoveryRepository: RecoveryStore = {
  async issue(email, digest, expires, deliver, now) {
    return prisma.$transaction(
      async (tx) => {
        const users = await tx.$queryRaw<
          { id: number; is_active: boolean }[]
        >`SELECT id,is_active FROM users WHERE email=${email} FOR UPDATE`;
        const user = users[0];
        if (!user?.is_active) return false;
        const previous = await tx.$queryRaw<
          { created_at: Date }[]
        >`SELECT created_at FROM password_recoveries WHERE user_id=${user.id}`;
        if (
          previous[0] &&
          previous[0].created_at.getTime() > now.getTime() - 60000
        )
          return false;
        const id = randomUUID();
        await tx.$executeRaw`INSERT INTO password_recoveries(id,user_id,token_hash,created_at,expires_at,consumed_at) VALUES(${id}::uuid,${user.id},${digest},${now},${expires},NULL) ON CONFLICT(user_id) DO UPDATE SET token_hash=EXCLUDED.token_hash,created_at=EXCLUDED.created_at,expires_at=EXCLUDED.expires_at,consumed_at=NULL`;
        // A delivery failure rolls back replacement, preserving the preceding link.
        // Bounded relay timeout; never retry sending automatically after ambiguous delivery.
        await deliver();
        return true;
      },
      { timeout: 10000 },
    );
  },
  async redeem(digest, passwordHash, now) {
    return prisma.$transaction(async (tx) => {
      const candidates = await tx.$queryRaw<
        { user_id: number }[]
      >`SELECT user_id FROM password_recoveries WHERE token_hash=${digest}`;
      if (!candidates[0]) throw invalid();
      const id = candidates[0].user_id;
      // Same lock order as issuance prevents reset/reissue races and double use.
      const users = await tx.$queryRaw<
        { is_active: boolean }[]
      >`SELECT is_active FROM users WHERE id=${id} FOR UPDATE`;
      if (!users[0]?.is_active) throw invalid();
      const consumed =
        await tx.$executeRaw`UPDATE password_recoveries SET consumed_at=${now} WHERE user_id=${id} AND token_hash=${digest} AND consumed_at IS NULL AND expires_at>clock_timestamp()`;
      if (consumed !== 1) throw invalid();
      await tx.user.update({
        where: { id },
        data: { passwordHash, tokenVersion: { increment: 1 } },
      });
      await tx.refreshSession.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: now },
      });
    });
  },
};
