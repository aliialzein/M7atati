import { logger } from '../../utils/logger.js';
import { prisma } from '../../database/prisma.js';
import { HttpError } from '../../types/http-error.js';
import { authRepository } from './auth.repository.js';
import { passwordService } from './password.service.js';
import type { AuthContext } from './auth.types.js';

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
