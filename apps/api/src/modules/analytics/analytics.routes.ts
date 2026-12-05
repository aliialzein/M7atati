import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { HttpError } from '../../types/http-error.js';
import { analyticsController } from './analytics.controller.js';
import { operationalDashboard } from './dashboard.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { positiveInteger } from '../../utils/query.validation.js';
import { z } from 'zod';
const emptySchema = z.object({}).strict();

export const managerAnalyticsRouter = Router();
managerAnalyticsRouter.get(
  '/stations/:stationId/dashboard',
  authenticate,
  authorize('reports.read'),
  authorize('orders.read'),
  authorize('attendance.read'),
  authorize('shifts.read'),
  asyncHandler(async (req, res) => {
    emptySchema.parse(req.query);
    res.set('Cache-Control', 'no-store');
    res.json(
      await operationalDashboard(
        req.auth!.user,
        positiveInteger.parse(req.params.stationId),
      ),
    );
  }),
);
managerAnalyticsRouter.get(
  '/stations/:stationId/analytics',
  (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  },
  authenticate,
  (req, _res, next) => {
    if (req.auth!.user.role !== 'MANAGER')
      return next(new HttpError('Insufficient permissions', 403));
    next();
  },
  authorize('reports.read'),
  authorize('attendance.read'),
  authorize('orders.read'),
  analyticsController.station,
);
