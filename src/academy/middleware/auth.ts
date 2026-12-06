import { asyncHandler } from '../../middleware/errorHandler';
import { requireAuth } from '../../middleware/requireAuth';
import { requireAdmin } from '../../middleware/requireAdmin';

/** The existing JWT middleware, wrapped so a rejected promise can never go unhandled. */
export const authed = asyncHandler(requireAuth);

/** Studio guard: signed in AND role === 'admin' (re-read from the DB on every request). */
export const adminOnly = [authed, requireAdmin];
