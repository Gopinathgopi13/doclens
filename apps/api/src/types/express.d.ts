import 'express-serve-static-core';
import type { UserRecord } from '../modules/auth/auth.repository.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** Set only by requireAuth, from the server-side session lookup. */
    auth?: { user: UserRecord };
  }
}
