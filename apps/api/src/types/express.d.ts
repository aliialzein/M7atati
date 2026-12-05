import type { AuthContext } from '../modules/auth/auth.types.ts';

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
    requestId?: string;
  }
}
