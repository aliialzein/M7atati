import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';

import { authenticate } from '../../middleware/authenticate.js';
import { HttpError } from '../../types/http-error.js';
import { authController } from './auth.controller.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { recoveryService } from './recovery.service.js';
import { recoveryConfig } from './recovery.config.js';
import {
  forgotPasswordSchema,
  resetPasswordSchema,
} from './auth.validation.js';

export function authRateLimiter(limit: number) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) =>
      next(new HttpError('Rate limit exceeded', 429)),
  });
}

export const authRouter = Router();
authRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
authRouter.post('/register', authRateLimiter(10), authController.register);
authRouter.post('/login', authRateLimiter(20), authController.login);
authRouter.post('/refresh', authRateLimiter(60), authController.refresh);
authRouter.post('/logout', authController.logout);
authRouter.get('/me', authenticate, authController.me);
authRouter.post(
  '/change-password',
  authenticate,
  authRateLimiter(20),
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    keyGenerator: (req) => String(req.auth!.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) =>
      next(new HttpError('Rate limit exceeded', 429)),
  }),
  authController.changePassword,
);
authRouter.get('/recovery-status', (_req, res) =>
  res.json({ available: recoveryService.available() }),
);
authRouter.post(
  '/forgot-password',
  authRateLimiter(recoveryConfig().ipLimit),
  asyncHandler(async (req, res) => {
    const { email } = forgotPasswordSchema.parse(req.body);
    res.json(await recoveryService.forgot(email));
  }),
);
authRouter.post(
  '/reset-password',
  authRateLimiter(20),
  asyncHandler(async (req, res) => {
    const { token, password } = resetPasswordSchema.parse(req.body);
    res.json(await recoveryService.reset(token, password));
  }),
);
