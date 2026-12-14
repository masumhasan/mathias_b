import { startEnv, Env, TestUser } from './helpers'; // must stay first
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

/* eslint-disable @typescript-eslint/no-explicit-any */
// With a public R2 domain configured, covers load from Cloudflare; private media still goes through the access-checked route.
process.env.R2_PUBLIC_URL = 'https://pub-test.r2.dev/'; // before startEnv() loads the app
let env: Env;
let admin: TestUser;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 2)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(64, 1)]);
const A = (m: string, u: string, body?: unknown) => env.call(m, `/api/academy/admin${u}`, { token: admin.token, body: m === 'GET' ? undefined : body });

function upload(kind: string, name: string, bytes: Buffer) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), name);
  return env.call('POST', `/api/academy/admin/uploads/${kind}`, { token: admin.token, raw: form });
}

before(async () => {
  env = await startEnv();
  admin = await env.makeUser('admin');
});
after(() => env.stop());

test('R2_PUBLIC_URL: image covers use the public R2 URL, video previews stay on the API', async () => {
  const img = await upload('image', 'c.png', PNG);
  const stored = await (await import('../../src/academy/models/MediaAsset')).MediaAsset.findById(img.json.asset.id);
  assert.equal(img.json.asset.previewUrl, `https://pub-test.r2.dev/${stored?.storageKey}`);

  const course = await A('POST', '/courses', { title: 'Cover Test', priceCents: 100, coverAssetId: img.json.asset.id });
  await (await import('../../src/academy/models/Course')).Course.updateOne({ _id: course.json.course._id }, { status: 'published' }); // publish rules are covered in studio.test
  const list = await env.call('GET', '/api/academy/courses');
  assert.equal(list.json.items[0].coverUrl, `https://pub-test.r2.dev/${stored?.storageKey}`);
  const detail = await env.call('GET', '/api/academy/courses/cover-test');
  assert.equal(detail.json.course.coverUrl, `https://pub-test.r2.dev/${stored?.storageKey}`);

  const vid = await upload('video', 'v.mp4', MP4);
  assert.match(vid.json.asset.previewUrl, /^\/api\/academy\/media\/[0-9a-f]{24}\?t=/);
});
