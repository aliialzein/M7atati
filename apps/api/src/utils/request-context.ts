import { AsyncLocalStorage } from 'node:async_hooks';
export interface RequestContext {
  requestId: string;
  userId?: number;
  role?: string;
  orderId?: number;
  operation?: string;
}
export const requestContext = new AsyncLocalStorage<RequestContext>();
