import { logger } from '../../utils/logger.js';
import { Router, type ErrorRequestHandler } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { HttpError } from '../../types/http-error.js';
import { fuelPricesController } from './fuel-prices.controller.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { sellingPricesService } from './fuel-prices.service.js';
import { pricingPolicyService } from './pricing-policy.service.js';
import {
  sellingPriceSchema,
  sellingPriceQuery,
  currentSellingPriceQuery,
  pricingPolicySchema,
  emptySchema,
} from './fuel-prices.validation.js';

export const fuelPricesRouter = Router();
fuelPricesRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
fuelPricesRouter.use(authenticate);
fuelPricesRouter.use((req, _res, next) => {
  if (req.auth!.user.role !== 'ADMIN')
    return next(new HttpError('Insufficient permissions', 403));
  next();
});
fuelPricesRouter.post(
  '/selling',
  authorize('pricing.update'),
  asyncHandler(async (req, res) => {
    res.status(201).json({
      price: await sellingPricesService.create(
        req.auth!,
        sellingPriceSchema.parse(req.body),
      ),
    });
  }),
);
fuelPricesRouter.get(
  '/overview',
  authorize('pricing.read'),
  asyncHandler(async (req, res) => {
    emptySchema.parse(req.query);
    res.json(await pricingPolicyService.overview());
  }),
);
fuelPricesRouter.post(
  '/policy/preview',
  authorize('pricing.update'),
  asyncHandler(async (req, res) => {
    emptySchema.parse(req.query);
    res.json(
      await pricingPolicyService.preview(
        req.auth!,
        pricingPolicySchema.parse(req.body),
      ),
    );
  }),
);
fuelPricesRouter.patch(
  '/policy',
  authorize('pricing.update'),
  asyncHandler(async (req, res) => {
    emptySchema.parse(req.query);
    res.json({
      policy: await pricingPolicyService.configure(
        req.auth!,
        pricingPolicySchema.parse(req.body),
      ),
    });
  }),
);
fuelPricesRouter.get(
  '/selling',
  authorize('pricing.read'),
  asyncHandler(async (req, res) => {
    res.json(
      await sellingPricesService.history(sellingPriceQuery.parse(req.query)),
    );
  }),
);
fuelPricesRouter.get(
  '/selling/current',
  authorize('pricing.read'),
  asyncHandler(async (req, res) => {
    const input = currentSellingPriceQuery.parse(req.query);
    res.json({
      price: await sellingPricesService.current(
        input.fuelTypeId,
        input.currency,
      ),
    });
  }),
);
fuelPricesRouter.post(
  '/refresh',
  authorize('pricing.update'),
  fuelPricesController.refresh,
);
fuelPricesRouter.get(
  '/current',
  authorize('pricing.read'),
  fuelPricesController.current,
);
fuelPricesRouter.get(
  '/history',
  authorize('pricing.read'),
  fuelPricesController.history,
);
// Only explicitly constructed HttpErrors have safe public messages. Unexpected DB/runtime
// errors continue through the shared handler; upstream bodies are never wrapped in HttpError.
const pricingErrors: ErrorRequestHandler = (error, _req, res, next) => {
  if (
    error instanceof HttpError &&
    error.statusCode >= 500 &&
    !res.headersSent
  ) {
    logger.error('Pricing integration failed', {
      event: 'pricing.sync.failed',
      statusCode: error.statusCode,
      error,
    });
    res.status(error.statusCode).json({ message: error.message });
    return;
  }
  next(error);
};
fuelPricesRouter.use(pricingErrors);
