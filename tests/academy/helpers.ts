/**
 * Test harness: real Express app + throwaway in-memory MongoDB.
 * IMPORT THIS FILE FIRST in every test: it sets env vars that src/ reads at import time,
 * and it never loads .env, so tests cannot reach the live database or live Stripe.
 */
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.JWT_SECRET = 'test-jwt-secret';
process.env.STRIPE_SECRET_KEY = 'sk_test_dummy_for_unit_tests';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret';
process.env.FRONTEND_URL = 'http://localhost:3000';
process.env.ACADEMY_ACCESS_CACHE_MS = '0'; // tests assert that revoking access bites at once
process.env.STORAGE_DRIVER = 'memory'; // never touch the real R2 bucket from tests
process.env.ACADEMY_UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'academy-test-'));
delete process.env.MONGODB_URL;

export interface TestUser {
  id: string;
  token: string;
  email: string;
}

export interface CallResult {
  status: number;
  headers: Headers;
  body: Buffer;
  json: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface Env {
  call(method: string, url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string>; raw?: BodyInit }): Promise<CallResult>;
  makeUser(role: 'user' | 'admin', banned?: boolean): Promise<TestUser>;
  stop(): Promise<void>;
}

export async function startEnv(): Promise<Env> {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'academy_test' });

  const { default: app } = await import('../../src/app');
  const { User } = await import('../../src/models/User');
  const { signToken } = await import('../../src/services/authService');
  await Promise.all(Object.values(mongoose.models).map((m) => m.init())); // build unique indexes now

  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let n = 0;

  return {
    async call(method, url, opts = {}) {
      const headers: Record<string, string> = { ...(opts.headers ?? {}) };
      if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
      let body: BodyInit | undefined = opts.raw;
      if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(opts.body);
      }
      const res = await fetch(base + url, { method, headers, body });
      const buf = Buffer.from(await res.arrayBuffer());
      let json: CallResult['json'] = {};
      try {
        json = JSON.parse(buf.toString()) as CallResult['json'];
      } catch {
        /* binary or empty body */
      }
      return { status: res.status, headers: res.headers, body: buf, json };
    },
    async makeUser(role, banned = false) {
      n += 1;
      const user = await User.create({
        email: `${role}${n}-${Date.now()}@test.local`,
        passwordHash: 'not-a-real-hash',
        role,
        firstName: 'Test',
        lastName: role,
        emailVerified: true,
        banned,
      });
      return { id: user.id as string, token: signToken(user), email: user.email };
    },
    async stop() {
      await new Promise((r) => server.close(r));
      await mongoose.disconnect();
      await mongod.stop();
      fs.rmSync(process.env.ACADEMY_UPLOAD_DIR as string, { recursive: true, force: true });
    },
  };
}
