import { startEnv, Env, TestUser } from './helpers'; // must stay first
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { Course } from '../../src/academy/models/Course';
import { CourseModule } from '../../src/academy/models/Module';
import { Lesson } from '../../src/academy/models/Lesson';
import { Quiz } from '../../src/academy/models/Quiz';
import { MediaAsset } from '../../src/academy/models/MediaAsset';
import { Enrollment } from '../../src/academy/models/Enrollment';
import { Book } from '../../src/academy/models/Book';
import { User } from '../../src/models/User';
import { storage } from '../../src/academy/storage';

/* eslint-disable @typescript-eslint/no-explicit-any */
let env: Env;
let admin: TestUser;
let student: TestUser;
const ids: Record<string, string> = {};
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(64, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 2)]);
const PDF = Buffer.from('%PDF-1.7\n' + 'x'.repeat(64));
const A = (m: string, u: string, body?: unknown, token = admin.token) => env.call(m, `/api/academy/admin${u}`, { token, body: m === 'GET' || m === 'DELETE' ? undefined : body });

function upload(kind: string, name: string, bytes: Buffer, token = admin.token) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), name);
  return env.call('POST', `/api/academy/admin/uploads/${kind}`, { token, raw: form });
}

before(async () => {
  env = await startEnv();
  [admin, student] = await Promise.all([env.makeUser('admin'), env.makeUser('user')]);
});
after(() => env.stop());

test('guard: anonymous is 401, a student is 403, an admin is in', async () => {
  for (const [m, u] of [
    ['GET', '/courses'],
    ['POST', '/courses'],
    ['GET', '/students'],
    ['GET', '/orders'],
    ['GET', '/uploads'],
    ['POST', '/uploads/video/direct'],
    ['POST', '/enrollments'],
  ]) {
    assert.equal((await env.call(m, `/api/academy/admin${u}`)).status, 401, `${m} ${u} anon`);
    assert.equal((await A(m, u, {}, student.token)).status, 403, `${m} ${u} student`);
  }
  assert.equal((await A('GET', '/courses')).status, 200);
  assert.equal((await env.call('GET', '/api/academy/nope')).status, 404); // admin guard does not swallow other URLs
});

test('course lifecycle: draft, publish rules, slug handling, visibility', async () => {
  const bad = await A('POST', '/courses', { title: '', priceCents: 100 });
  assert.equal(bad.status, 400);
  assert.equal((await A('POST', '/courses', { title: 'X', priceCents: -5 })).status, 400);

  const made = await A('POST', '/courses', {
    title: 'Auslands Visa Guide', priceCents: 19900, categories: ['visa'],
    landing: { subtitle: 'Hello', hacker: '<script>', outcomes: [{ title: 'T', text: 'x' }] },
    status: 'published', // cannot be forced at creation
  });
  assert.equal(made.status, 201);
  ids.course = made.json.course._id;
  assert.equal(made.json.course.slug, 'auslands-visa-guide');
  assert.equal(made.json.course.status, 'draft');
  assert.equal(made.json.course.landing.hacker, undefined); // unknown keys are stripped
  assert.equal((await A('POST', '/courses', { title: 'Dup', slug: 'auslands-visa-guide', priceCents: 100 })).status, 409);
  assert.equal((await env.call('GET', '/api/academy/courses/auslands-visa-guide')).status, 404); // draft is private

  const early = await A('PATCH', `/courses/${ids.course}`, { status: 'published' });
  assert.equal(early.status, 422); // no lessons yet

  const mod = await A('POST', `/courses/${ids.course}/modules`, { title: 'Module 1' });
  ids.m1 = mod.json.module._id;
  const les = await A('POST', `/modules/${ids.m1}/lessons`, { kind: 'article', title: 'Intro', body: 'Hi', durationSec: 30 });
  ids.l1 = les.json.lesson._id;

  assert.equal((await A('PATCH', `/courses/${ids.course}`, { status: 'published', priceCents: 10 })).status, 422); // below Stripe floor
  const pub = await A('PATCH', `/courses/${ids.course}`, { status: 'published', listPriceCents: 29900 });
  assert.equal(pub.status, 200);
  assert.equal((await env.call('GET', '/api/academy/courses/auslands-visa-guide')).status, 200);

  const unset = await A('PATCH', `/courses/${ids.course}`, { listPriceCents: null });
  assert.equal(unset.json.course.listPriceCents, undefined);
});

test('uploads: real files accepted, spoofed or oversized files refused, names never trusted', async () => {
  const video = await upload('video', '../../evil name.mp4', MP4);
  assert.equal(video.status, 201);
  ids.video = video.json.asset.id;
  assert.equal(video.json.asset.status, 'ready');
  assert.equal(video.json.asset.mime, 'video/mp4');
  const doc = await MediaAsset.findById(ids.video);
  assert.match(doc?.storageKey ?? '', /^academy\/videos\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.mp4$/);
  assert.equal(await storage.size(doc?.storageKey as string), MP4.length); // stored in the storage driver, not on local disk
  assert.equal((await env.call('GET', video.json.asset.previewUrl)).status, 200); // signed preview streams

  assert.equal((await upload('pdf', 'fake.pdf', Buffer.from('<html><script>alert(1)</script></html>'))).status, 415); // bytes lie
  assert.equal((await upload('video', 'movie.exe', MP4)).status, 415); // extension
  assert.equal((await upload('video', 'real.mp4', PNG)).status, 415); // wrong content for kind
  assert.equal((await upload('image', 'big.png', Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]))).status, 413);
  assert.equal((await upload('movie', 'a.mp4', MP4)).status, 404);
  assert.equal((await upload('image', 'x.png', PNG, student.token)).status, 403);
  assert.equal((await env.call('POST', '/api/academy/admin/uploads/image', { token: admin.token, body: {} })).status, 400); // no multipart

  const leftovers = fs.readdirSync(path.join(process.env.ACADEMY_UPLOAD_DIR as string, 'incoming'));
  assert.equal(leftovers.length, 0, 'rejected uploads must not leave temp files');

  const img = await upload('image', 'cover.png', PNG);
  ids.image = img.json.asset.id;
  ids.pdf = (await upload('pdf', 'book.pdf', PDF)).json.asset.id;
  assert.equal((await A('GET', '/uploads?kind=image')).json.items.length, 1);
});

test('direct uploads: accept only valid metadata and keep incomplete objects unusable', async () => {
  const started = await A('POST', '/uploads/video/direct', { originalName: 'lesson.mp4', size: MP4.length });
  assert.equal(started.status, 201);
  assert.match(started.json.url, /^memory:\/\/upload\//);

  const pending = await MediaAsset.findById(started.json.id);
  assert.equal(pending?.status, 'uploaded');
  assert.equal((await A('POST', `/uploads/${started.json.id}/direct/complete`)).status, 409);

  const tempPath = path.join(process.env.ACADEMY_UPLOAD_DIR as string, `direct-${Date.now()}.tmp`);
  fs.writeFileSync(tempPath, MP4);
  await storage.adopt(tempPath, pending?.storageKey as string);
  const completed = await A('POST', `/uploads/${started.json.id}/direct/complete`);
  assert.equal(completed.status, 200);
  assert.equal(completed.json.asset.status, 'ready');
  assert.equal(completed.json.asset.mime, 'video/mp4');
  assert.equal((await A('DELETE', `/uploads/${started.json.id}`)).status, 200);

  const abandoned = await A('POST', '/uploads/video/direct', { originalName: 'abandoned.mp4', size: MP4.length });
  assert.equal(abandoned.status, 201);
  assert.equal((await A('DELETE', `/uploads/${abandoned.json.id}/direct`)).status, 204);
  assert.equal(await MediaAsset.exists({ _id: abandoned.json.id }), null);

  const forged = await A('POST', '/uploads/video/direct', { originalName: 'not-a-video.mp4', size: PNG.length });
  const forgedAsset = await MediaAsset.findById(forged.json.id);
  const forgedPath = path.join(process.env.ACADEMY_UPLOAD_DIR as string, `forged-${Date.now()}.tmp`);
  fs.writeFileSync(forgedPath, PNG);
  await storage.adopt(forgedPath, forgedAsset?.storageKey as string);
  assert.equal((await A('POST', `/uploads/${forged.json.id}/direct/complete`)).status, 415);
  assert.equal(await MediaAsset.exists({ _id: forged.json.id }), null);

  assert.equal((await A('POST', '/uploads/video/direct', { originalName: 'lesson.pdf', size: MP4.length })).status, 415);
  assert.equal((await A('POST', '/uploads/video/direct', { originalName: 'lesson.mp4', size: 0 })).status, 400);
});

test('attaching media: kinds are enforced, attached files become published and cannot be deleted', async () => {
  const mod2 = (await A('POST', `/courses/${ids.course}/modules`, { title: 'Module 2' })).json.module._id;
  const vid = await A('POST', `/modules/${mod2}/lessons`, { kind: 'video', title: 'Video', assetId: ids.pdf });
  assert.equal(vid.status, 400); // a PDF is not a video
  assert.equal((await A('POST', `/modules/${mod2}/lessons`, { kind: 'article', title: 'A', assetId: ids.video })).status, 400);

  const ok = await A('POST', `/modules/${mod2}/lessons`, { kind: 'video', title: 'Video', assetId: ids.video, freePreview: true });
  assert.equal(ok.status, 201);
  ids.l2 = ok.json.lesson._id;
  ids.m2 = mod2;
  assert.equal((await MediaAsset.findById(ids.video))?.status, 'published');
  assert.equal((await A('DELETE', `/uploads/${ids.video}`)).status, 409);

  const cover = await A('PATCH', `/courses/${ids.course}`, { coverAssetId: ids.image });
  assert.equal(cover.status, 200);
  const pub = await env.call('GET', '/api/academy/courses/auslands-visa-guide');
  assert.equal((await env.call('GET', pub.json.course.coverUrl)).status, 200);
  assert.equal((await A('PATCH', `/courses/${ids.course}`, { coverAssetId: ids.video })).status, 400); // cover must be an image

  await A('PATCH', `/lessons/${ids.l2}`, { assetId: null });
  const spare = await A('DELETE', `/uploads/${ids.video}`);
  assert.equal(spare.status, 200);
  assert.equal(await MediaAsset.countDocuments({ _id: ids.video }), 0);
});

test('curriculum: reorder needs the exact set, quiz rules, key visible to admin only', async () => {
  const l3 = (await A('POST', `/modules/${ids.m1}/lessons`, { kind: 'quiz', title: 'Check' })).json.lesson._id;
  ids.l3 = l3;

  assert.equal((await A('POST', `/modules/${ids.m1}/lessons/reorder`, { ids: [l3] })).status, 400); // drops one
  assert.equal((await A('POST', `/modules/${ids.m1}/lessons/reorder`, { ids: [l3, l3] })).status, 400);
  assert.equal((await A('POST', `/modules/${ids.m1}/lessons/reorder`, { ids: [l3, ids.l1] })).status, 200);
  const order = (await Lesson.find({ moduleId: ids.m1 }).sort({ order: 1 })).map((l) => String(l._id));
  assert.deepEqual(order, [l3, ids.l1]);

  assert.equal((await A('POST', `/courses/${ids.course}/modules/reorder`, { ids: [ids.m2, ids.m1] })).status, 200);
  const mods = (await CourseModule.find({ courseId: ids.course }).sort({ order: 1 })).map((m) => String(m._id));
  assert.deepEqual(mods, [ids.m2, ids.m1]);

  const quiz = { passMarkPct: 60, questions: [{ prompt: 'Q', options: ['a', 'b'], correctIndex: 1 }] };
  assert.equal((await A('PATCH', `/lessons/${ids.l1}/quiz`, quiz)).status, 400); // article lesson
  assert.equal((await A('PATCH', `/lessons/${l3}/quiz`, { ...quiz, questions: [{ prompt: 'Q', options: ['a', 'b'], correctIndex: 5 }] })).status, 400);
  assert.equal((await A('PATCH', `/lessons/${l3}/quiz`, { passMarkPct: 60, questions: [] })).status, 400);
  assert.equal((await A('PATCH', `/lessons/${l3}/quiz`, quiz)).status, 200);
  assert.equal((await A('PATCH', `/lessons/${l3}/quiz`, { ...quiz, passMarkPct: 80 })).status, 200); // replace, not duplicate
  assert.equal(await Quiz.countDocuments({ lessonId: l3 }), 1);
  assert.equal((await A('GET', `/lessons/${l3}/quiz`)).json.quiz.questions[0].correctIndex, 1);

  await Enrollment.create({ userId: student.id, kind: 'course', itemId: ids.course });
  const seen = await env.call('GET', `/api/academy/lessons/${l3}`, { token: student.token });
  assert.ok(!seen.body.toString().includes('correctIndex'));
  await Enrollment.deleteMany({ userId: student.id });
});

test('books: PDF required to publish, public view never exposes the file id', async () => {
  const made = await A('POST', '/books', { title: 'Visa Playbook', priceCents: 2900, chapters: [{ title: 'One' }] });
  assert.equal(made.status, 201);
  ids.book = made.json.book._id;
  assert.equal((await A('PATCH', `/books/${ids.book}`, { status: 'published' })).status, 422);
  assert.equal((await A('PATCH', `/books/${ids.book}`, { pdfAssetId: ids.image })).status, 400);

  const pub = await A('PATCH', `/books/${ids.book}`, { pdfAssetId: ids.pdf, status: 'published' });
  assert.equal(pub.status, 200);
  const view = await env.call('GET', '/api/academy/books/visa-playbook');
  assert.equal(view.status, 200);
  assert.ok(!view.body.toString().includes(ids.pdf));
  assert.equal((await env.call('GET', `/api/academy/media/${ids.pdf}`)).status, 401);
});

test('people: grant by email, student list is safe, revoke closes access', async () => {
  assert.equal((await A('POST', '/enrollments', { email: 'ghost@nowhere.test', kind: 'course', itemId: ids.course })).status, 404);
  assert.equal((await A('POST', '/enrollments', { email: student.email, kind: 'course', itemId: '507f1f77bcf86cd799439011' })).status, 404);

  assert.equal((await A('POST', '/enrollments', { email: student.email.toUpperCase(), kind: 'course', itemId: ids.course })).status, 201);
  assert.equal((await A('POST', '/enrollments', { email: student.email, kind: 'course', itemId: ids.course })).status, 201); // idempotent
  const enrol = await Enrollment.findOne({ userId: student.id });
  assert.equal(enrol?.source, 'admin');
  assert.equal(await Enrollment.countDocuments({ userId: student.id }), 1);

  const mine = await env.call('GET', '/api/academy/me/enrollments', { token: student.token });
  assert.equal(mine.json.courses[0].slug, 'auslands-visa-guide');

  const list = await A('GET', `/students?q=${encodeURIComponent(student.email.slice(0, 8))}`);
  assert.equal(list.json.total, 1);
  assert.equal(list.json.items[0].email, student.email);
  assert.ok(!list.body.toString().includes('passwordHash'));

  const detail = await A('GET', `/students/${student.id}`);
  assert.equal(detail.json.enrollments[0].title, 'Auslands Visa Guide');
  assert.equal(detail.json.enrollments[0].progressPct, 0);
  assert.ok(!detail.body.toString().includes('passwordHash'));
  assert.equal((await A('GET', '/students/not-an-id')).status, 404);

  assert.equal((await A('GET', '/orders?status=paid')).status, 200);
  assert.equal((await A('GET', '/orders?status=bogus')).status, 400);

  assert.equal((await A('DELETE', `/enrollments/${enrol?.id as string}`)).status, 200);
  assert.equal((await env.call('GET', `/api/academy/learn/auslands-visa-guide`, { token: student.token })).status, 403);
  assert.equal((await A('DELETE', `/enrollments/507f1f77bcf86cd799439011`)).status, 404);
});

test('delete rules: courses and books with students are protected, empty ones cascade', async () => {
  assert.equal((await A('DELETE', `/courses/${ids.course}`)).status, 409); // has an (revoked) enrolment record
  assert.equal((await A('DELETE', `/books/${ids.book}`)).status, 200);

  const c = (await A('POST', '/courses', { title: 'Throwaway', priceCents: 100 })).json.course._id;
  const m = (await A('POST', `/courses/${c}/modules`, { title: 'M' })).json.module._id;
  const l = (await A('POST', `/modules/${m}/lessons`, { kind: 'quiz', title: 'Q' })).json.lesson._id;
  await A('PATCH', `/lessons/${l}/quiz`, { questions: [{ prompt: 'p', options: ['a', 'b'], correctIndex: 0 }] });
  assert.equal((await A('DELETE', `/courses/${c}`)).status, 200);
  assert.deepEqual(
    await Promise.all([Course.countDocuments({ _id: c }), CourseModule.countDocuments({ courseId: c }), Lesson.countDocuments({ courseId: c }), Quiz.countDocuments({ courseId: c })]),
    [0, 0, 0, 0],
  );
  assert.equal(await Book.countDocuments(), 0);
});

test('studio list: counts include lessons and active students', async () => {
  await Enrollment.updateOne({ userId: student.id }, { $unset: { revokedAt: 1 } });
  const r = await A('GET', '/courses');
  const row = r.json.items.find((c: any) => c.slug === 'auslands-visa-guide');
  assert.equal(row.lessonCount, 3);
  assert.equal(row.studentCount, 1);
  assert.ok(await User.exists({ _id: student.id }));
});

test('dashboard: numbers come from real orders and enrolments; featured flag reaches the catalog', async () => {
  const { Order } = await import('../../src/academy/models/Order');
  const empty = await A('GET', '/dashboard');
  assert.equal(empty.json.revenue.totalCents, 0);
  assert.equal(empty.json.revenue.monthly.length, 6);

  await Order.create({
    userId: student.id, status: 'paid', paidAt: new Date(), amountCents: 19900, currency: 'eur',
    items: [{ kind: 'course', itemId: ids.course, title: 'Auslands Visa Guide', priceCents: 19900 }],
  });
  await Order.create({
    userId: student.id, status: 'pending', amountCents: 500, currency: 'eur',
    items: [{ kind: 'course', itemId: ids.course, title: 'Auslands Visa Guide', priceCents: 500 }],
  });

  const d = (await A('GET', '/dashboard')).json;
  assert.equal(d.revenue.totalCents, 19900);
  assert.equal(d.revenue.last30DaysCents, 19900);
  assert.equal(d.revenue.monthly[5].cents, 19900); // current month is the last bucket
  assert.equal(d.currency, 'eur');
  assert.deepEqual([d.orders.paid, d.orders.pending], [1, 1]);
  assert.equal(d.students.active, 1);
  assert.equal(d.courses.published, 1);
  assert.equal(d.topCourses[0].title, 'Auslands Visa Guide');
  assert.equal(d.recentOrders.length, 1); // pending orders are not activity yet
  assert.equal(d.recentOrders[0].customerEmail, student.email);
  assert.equal((await A('GET', '/dashboard', undefined, student.token)).status, 403);

  assert.equal((await A('PATCH', `/courses/${ids.course}`, { featured: true })).status, 200);
  const list = await env.call('GET', '/api/academy/courses');
  assert.equal(list.json.items[0].featured, true);
});
