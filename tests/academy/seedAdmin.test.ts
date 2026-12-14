import { startEnv, Env } from './helpers'; // must stay first
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { User } from '../../src/models/User';
import { seedSuperAdmin } from '../../src/services/seedAdminService';

const EMAIL = 'mathiasschulze@me.com';
let env: Env;

before(async () => {
  env = await startEnv();
});
after(async () => {
  delete process.env.SUPERADMIN_PASSWORD;
  await env.stop();
});

test('superadmin seed: no password or a weak one creates nothing and does not crash', async () => {
  await User.deleteMany({ email: EMAIL });
  delete process.env.SUPERADMIN_PASSWORD;
  await seedSuperAdmin();
  assert.equal(await User.countDocuments({ email: EMAIL }), 0);

  process.env.SUPERADMIN_PASSWORD = 'Test@123'; // 8 chars: below the minimum
  await seedSuperAdmin();
  assert.equal(await User.countDocuments({ email: EMAIL }), 0);
});

test('superadmin seed: strong env password creates the admin once and never overwrites it', async () => {
  await User.deleteMany({ email: EMAIL });
  process.env.SUPERADMIN_PASSWORD = 'first-Password-2026!';
  await seedSuperAdmin();
  const created = await User.findOne({ email: EMAIL });
  assert.equal(created?.role, 'admin');
  assert.equal(await bcrypt.compare('first-Password-2026!', created?.passwordHash ?? ''), true);

  process.env.SUPERADMIN_PASSWORD = 'other-Password-2026!';
  await seedSuperAdmin(); // account exists: password must stay as it was
  const again = await User.findOne({ email: EMAIL });
  assert.equal(await bcrypt.compare('first-Password-2026!', again?.passwordHash ?? ''), true);
});
