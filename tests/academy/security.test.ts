import { startEnv, Env } from './helpers'; // must stay first
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { User } from '../../src/models/User';
import { verifyOtp, resetPassword } from '../../src/services/authService';

let env: Env;
before(async () => {
  env = await startEnv();
});
after(() => env.stop());

const FUTURE = () => new Date(Date.now() + 10 * 60_000);
const base = { passwordHash: 'x', role: 'user' as const, firstName: 'T', lastName: 'T' };
const status = (r: PromiseSettledResult<unknown>): number => (r.status === 'fulfilled' ? 200 : (r.reason as { statusCode?: number }).statusCode ?? 500);

test('verify-otp: 20 parallel wrong guesses are cut off after 5, and the right code is then refused', async () => {
  const email = 'otp-race@test.local';
  await User.create({ ...base, email, emailVerified: false, otpCode: '123456', otpExpiresAt: FUTURE(), otpAttempts: 0 });
  const codes = (await Promise.allSettled(Array.from({ length: 20 }, () => verifyOtp(email, '000000')))).map(status);
  assert.equal(codes.filter((c) => c === 400).length, 5);
  assert.equal(codes.filter((c) => c === 429).length, 15);
  await assert.rejects(verifyOtp(email, '123456'), { statusCode: 429 });
});

test('verify-otp: the right code still works, even for an account created before the attempts field existed', async () => {
  const email = 'otp-ok@test.local';
  await User.create({ ...base, email, emailVerified: false, otpCode: '654321', otpExpiresAt: FUTURE() });
  await User.collection.updateOne({ email }, { $unset: { otpAttempts: 1 } });
  const { token, user } = await verifyOtp(email, '654321');
  assert.ok(token);
  assert.equal(user.email, email);
  assert.equal((await User.findOne({ email }))?.emailVerified, true);
});

test('reset-password: parallel wrong guesses are cut off after 5; the right code changes the password', async () => {
  const email = 'reset-race@test.local';
  await User.create({ ...base, email, emailVerified: true, resetOtpCode: '111222', resetOtpExpiresAt: FUTURE(), resetOtpAttempts: 0 });
  const codes = (await Promise.allSettled(Array.from({ length: 20 }, () => resetPassword(email, '000000', 'New-Passw0rd!')))).map(status);
  assert.equal(codes.filter((c) => c === 400).length, 5);
  assert.equal(codes.filter((c) => c === 429).length, 15);
  await assert.rejects(resetPassword(email, '111222', 'New-Passw0rd!'), { statusCode: 429 });

  const ok = 'reset-ok@test.local';
  await User.create({ ...base, email: ok, emailVerified: true, resetOtpCode: '333444', resetOtpExpiresAt: FUTURE(), resetOtpAttempts: 0 });
  await resetPassword(ok, '333444', 'New-Passw0rd!');
  assert.equal(await bcrypt.compare('New-Passw0rd!', (await User.findOne({ email: ok }))?.passwordHash ?? ''), true);
});

test('studio uploads: object-prototype names are not upload kinds (404, not a hung request)', async () => {
  const admin = await env.makeUser('admin');
  for (const kind of ['constructor', 'toString', '__proto__']) {
    const r = await env.call('POST', `/api/academy/admin/uploads/${kind}`, { token: admin.token, raw: 'x' });
    assert.equal(r.status, 404, kind);
  }
});
