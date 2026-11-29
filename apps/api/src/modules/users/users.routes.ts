import { Router } from 'express';

import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { HttpError } from '../../types/http-error.js';
import { usersController } from './users.controller.js';

export const usersRouter = Router();
usersRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
usersRouter.use(authenticate);
usersRouter.get('/', authorize('users.read'), usersController.list);
usersRouter.get('/:id', authorize('users.read'), usersController.get);
usersRouter.post(
  '/',
  (req, _res, next) => {
    if (!['ADMIN', 'HR'].includes(req.auth!.user.role))
      return next(new HttpError('Only ADMIN and HR may create employees', 403));
    next();
  },
  authorize('users.create'),
  usersController.create,
);
usersRouter.post(
  '/:id/transfer',
  authorize('employees.transfer'),
  usersController.transfer,
);
const adminAccountUpdate: import('express').RequestHandler = (
  req,
  _res,
  next,
) => {
  if (req.auth!.user.role !== 'ADMIN')
    return next(new HttpError('Insufficient permissions', 403));
  next();
};
usersRouter.patch(
  '/:id',
  adminAccountUpdate,
  authorize('users.update'),
  usersController.update,
);
usersRouter.patch(
  '/:id/status',
  adminAccountUpdate,
  authorize('users.update'),
  usersController.status,
);
