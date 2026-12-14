import { startEnv, Env, TestUser } from './helpers'; // must stay first
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import { Types } from 'mongoose';
import { Course } from '../../src/academy/models/Course';
import { CourseModule } from '../../src/academy/models/Module';
import { Lesson } from '../../src/academy/models/Lesson';
import { MediaAsset } from '../../src/academy/models/MediaAsset';
import { Enrollment } from '../../src/academy/models/Enrollment';
import { storage } from '../../src/academy/storage';
import { signedMediaUrl } from '../../src/academy/services/mediaService';

let env: Env;
let student: TestUser;
let outsider: TestUser;
let admin: TestUser;
let courseId: Types.ObjectId;
let videoAsset: Types.ObjectId;
let imageAsset: Types.ObjectId;
const VIDEO = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.from('0123456789abcdef')]);

async function addAsset(kind: 'video' | 'image', mime: string, bytes: Buffer, owner: string): Promise<Types.ObjectId> {
  const key = `${kind}/${new Types.ObjectId()}.bin`;
  const tmp = path.join(process.env.ACADEMY_UPLOAD_DIR as string, `tmp-${Date.now()}-${Math.random()}`);
  await fs.writeFile(tmp, bytes);
  await storage.adopt(tmp, key);
  const a = await MediaAsset.create({ storageKey: key, originalName: 'f.bin', mime, size: bytes.length, kind, status: 'published', ownerId: owner });
  return a._id;
}

before(async () => {
  env = await startEnv();
  [student, outsider, admin] = await Promise.all([env.makeUser('user'), env.makeUser('user'), env.makeUser('admin')]);
  imageAsset = await addAsset('image', 'image/png', Buffer.alloc(32, 1), admin.id);
  videoAsset = await addAsset('video', 'video/mp4', VIDEO, admin.id);

  const course = await Course.create({
    slug: 'visa-101', title: 'Visa 101', categories: ['visa'], priceCents: 9900, status: 'published',
    coverAssetId: imageAsset, landing: { subtitle: 'Start here' },
  });
  courseId = course._id;
  await Course.create({ slug: 'secret-draft', title: 'Draft', categories: ['visa'], priceCents: 100, status: 'draft' });
  await Course.create({ slug: 'tax-basics', title: 'Tax (basics) [v2]', categories: ['tax'], priceCents: 500, status: 'published' });

  const mod = await CourseModule.create({ courseId, title: 'Intro', order: 1 });
  await Lesson.create({ courseId, moduleId: mod._id, kind: 'video', title: 'Locked video', order: 1, durationSec: 60, assetId: videoAsset, body: 'SECRET-BODY' });
  await Enrollment.create({ userId: student.id, kind: 'course', itemId: courseId });
});

after(() => env.stop());

test('public list shows published courses only, with counts and no secrets', async () => {
  const r = await env.call('GET', '/api/academy/courses');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items.map((c: { slug: string }) => c.slug).sort(), ['tax-basics', 'visa-101']);
  const visa = r.json.items.find((c: { slug: string }) => c.slug === 'visa-101');
  assert.equal(visa.lessonCount, 1);
  assert.equal(visa.durationSec, 60);
  assert.equal(visa.coverUrl, `/api/academy/media/${imageAsset}`);
});

test('filters: category and regex-special search text do not crash or leak', async () => {
  const cat = await env.call('GET', '/api/academy/courses?category=tax');
  assert.equal(cat.json.items.length, 1);
  const q = await env.call('GET', `/api/academy/courses?q=${encodeURIComponent('(basics) [v2]')}`);
  assert.equal(q.status, 200);
  assert.equal(q.json.items.length, 1);
});

test('course detail hides lesson body, asset ids and media for locked lessons', async () => {
  const r = await env.call('GET', '/api/academy/courses/visa-101');
  assert.equal(r.status, 200);
  const raw = r.body.toString();
  assert.ok(!raw.includes('SECRET-BODY'));
  assert.ok(!raw.includes(String(videoAsset)));
  assert.equal(r.json.course.modules[0].lessons[0].title, 'Locked video');
  assert.equal((await env.call('GET', '/api/academy/courses/secret-draft')).status, 404);
});

test('media: images are public and cross-origin embeddable', async () => {
  const r = await env.call('GET', `/api/academy/media/${imageAsset}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal((await env.call('GET', '/api/academy/media/not-an-id')).status, 404);
});

test('media: video needs login and enrollment', async () => {
  const url = `/api/academy/media/${videoAsset}`;
  assert.equal((await env.call('GET', url)).status, 401);
  assert.equal((await env.call('GET', url, { token: outsider.token })).status, 403);
  const ok = await env.call('GET', url, { token: student.token });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'private, no-store');
  assert.equal((await env.call('GET', url, { token: admin.token })).status, 200);
});

test('media: Range returns 206 with the exact bytes; bad range is 416', async () => {
  const url = `/api/academy/media/${videoAsset}`;
  const part = await env.call('GET', url, { token: student.token, headers: { Range: 'bytes=12-15' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 12-15/${VIDEO.length}`);
  assert.deepEqual(part.body, VIDEO.subarray(12, 16));
  const bad = await env.call('GET', url, { token: student.token, headers: { Range: `bytes=${VIDEO.length + 5}-` } });
  assert.equal(bad.status, 416);
});

test('media: signed URL works for its asset only, and dies with enrollment or ban', async () => {
  const signed = signedMediaUrl(student.id, videoAsset);
  assert.equal((await env.call('GET', signed)).status, 200);

  const otherVideo = await addAsset('video', 'video/mp4', VIDEO, admin.id);
  const wrongAsset = signed.replace(String(videoAsset), String(otherVideo));
  assert.equal((await env.call('GET', wrongAsset)).status, 401);

  const stranger = signedMediaUrl(outsider.id, videoAsset);
  assert.equal((await env.call('GET', stranger)).status, 403);

  await Enrollment.updateOne({ userId: student.id, itemId: courseId }, { revokedAt: new Date() });
  assert.equal((await env.call('GET', signed)).status, 403);
  await Enrollment.updateOne({ userId: student.id, itemId: courseId }, { $unset: { revokedAt: 1 } });

  const banned = await env.makeUser('user', true);
  assert.equal((await env.call('GET', signedMediaUrl(banned.id, videoAsset))).status, 401);
});

test('an auth token cannot be used as a media token', async () => {
  const r = await env.call('GET', `/api/academy/media/${videoAsset}?t=${student.token}`);
  assert.equal(r.status, 401);
});
