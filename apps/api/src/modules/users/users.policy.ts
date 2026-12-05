import { HttpError } from '../../types/http-error.js';
import { logger } from '../../utils/logger.js';
import type { UserProfile } from '../auth/auth.types.js';

// Applies to management only. CUSTOMER registration and controlled admin
// provisioning have their own fixed/trusted contracts.
export function assertAssignableRole(actor: UserProfile, requested: string) {
  if (
    requested === 'ADMIN' ||
    (actor.role === 'HR' && requested !== 'EMPLOYEE')
  ) {
    logger.warn('Forbidden role assignment rejected', {
      event: 'users.role_assignment.rejected',
      actorId: actor.id,
      role: requested,
      reason: 'FORBIDDEN_TARGET_ROLE',
    });
    throw new HttpError(
      requested === 'ADMIN'
        ? 'ADMIN cannot be assigned through user management'
        : 'HR may create EMPLOYEE accounts only',
      403,
    );
  }
}
