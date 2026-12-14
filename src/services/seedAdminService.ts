import bcrypt from 'bcryptjs';
import { User } from '../models/User';
import logger from '../utils/logger';

const SUPERADMIN_EMAIL = 'mathiasschulze@me.com';
const MIN_PASSWORD_LENGTH = 12;

/**
 * Ensures the superadmin account always exists with admin access, without
 * touching its password once created — so a password reset/change by the
 * superadmin survives future server restarts instead of being overwritten.
 * The first-time password comes from the SUPERADMIN_PASSWORD env var; with no
 * (or a weak) value the account is not created, so no default ever ships.
 */
export async function seedSuperAdmin(): Promise<void> {
  const existing = await User.findOne({ email: SUPERADMIN_EMAIL });

  if (existing) {
    if (existing.role !== 'admin' || !existing.emailVerified) {
      existing.role = 'admin';
      existing.emailVerified = true;
      await existing.save();
      logger.info('Superadmin account upgraded to admin role', { email: SUPERADMIN_EMAIL });
    }
    return;
  }

  const password = process.env.SUPERADMIN_PASSWORD ?? '';
  if (password.length < MIN_PASSWORD_LENGTH) {
    logger.warn(`Superadmin account not created: set SUPERADMIN_PASSWORD (at least ${MIN_PASSWORD_LENGTH} characters)`, { email: SUPERADMIN_EMAIL });
    return;
  }

  const passwordHash = await bcrypt.hash(password, 10);
  await User.create({
    email: SUPERADMIN_EMAIL,
    passwordHash,
    role: 'admin',
    firstName: 'Mathias',
    lastName: 'Schulze',
    emailVerified: true,
  });

  logger.info('Superadmin account created', { email: SUPERADMIN_EMAIL });
}
