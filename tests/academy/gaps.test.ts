import { startEnv, Env, TestUser } from './helpers'; // must stay first
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { stripe } from '../../src/services/stripeService';
import { User } from '../../src/models/User';
import { Course } from '../../src/academy/models/Course';
import { CourseModule } from '../../src/academy/models/Module';
import { Lesson } from '../../src/academy/models/Lesson';
import { Quiz } from '../../src/academy/models/Quiz';
import { LessonProgress } from '../../src/academy/models/LessonProgress';
import { Enrollment } from '../../src/academy/models/Enrollment';
import { Order } from '../../src/academy/models/Order';
import { Submission } from '../../src/academy/models/Submission';

/* eslint-disable @typescript-eslint/no-explicit-any */
let env: Env;
let student: TestUser;
let outsider: TestUser;
let admin: TestUser;
let courseId: Types.ObjectId;
const ids: Record<string, any> = {};
const api = (m: string, u: string, token?: string, body?: unknown) => env.call(m, `/api/academy${u}`, { token, body });
const adm = (m: string, u: string, body?: unknown) => api(m, `/admin${u}`, admin.token, body);

before(async () => {
  env = await startEnv();
  [student, outsider, admin] = await Promise.all([env.makeUser('user'), env.makeUser('user'), env.makeUser('admin')]);

  courseId = (await Course.create({ slug: 'gaps', title: 'Gaps', priceCents: 5000, status: 'published' }))._id;
  const mod = await CourseModule.create({ courseId, title: 'M1', order: 1 });
  const mk = (order: number, extra: Record<string, unknown>) => Lesson.create({ courseId, moduleId: mod._id, order, title: `L${order}`, ...extra });
  ids.article = (await mk(1, { kind: 'article', body: 'text' }))._id;
  ids.assignment = (await mk(2, { kind: 'assignment', body: 'Write 3 lines' }))._id;
  ids.quiz = (await mk(3, { kind: 'quiz' }))._id;
  ids.module = mod._id;
  ids.quizDoc = (await Quiz.create({ lessonId: ids.quiz, courseId, passMarkPct: 50, questions: [{ prompt: 'Q', options: ['a', 'b'], correctIndex: 1 }] }))._id;
  await Enrollment.create({ userId: student.id, kind: 'course', itemId: courseId });
});
after(() => env.stop());

test('a quiz lesson cannot be completed by calling the progress endpoint', async () => {
  const r = await api('POST', `/lessons/${ids.quiz}/progress`, student.token, { completed: true });
  assert.equal(r.status, 400);
  assert.equal(await LessonProgress.countDocuments({ userId: student.id, lessonId: ids.quiz }), 0);
});

test('assignment: submit once, resubmit, learner sees feedback, admin reviews', async () => {
  const url = `/lessons/${ids.assignment}/submission`;
  assert.equal((await api('POST', url, outsider.token, { text: 'hi' })).status, 403);
  assert.equal((await api('POST', url, student.token, { text: '' })).status, 400);
  assert.equal((await api('POST', `/lessons/${ids.article}/submission`, student.token, { text: 'x' })).status, 400); // not an assignment

  const first = await api('POST', url, student.token, { text: 'my answer' });
  assert.equal(first.status, 201);
  assert.equal(first.json.submission.status, 'submitted');
  assert.equal((await LessonProgress.findOne({ userId: student.id, lessonId: ids.assignment }))?.completed, true);
  await api('POST', url, student.token, { text: 'better answer' });
  assert.equal(await Submission.countDocuments({ userId: student.id }), 1); // replaced, not duplicated

  const queue = await adm('GET', '/submissions?status=submitted');
  assert.equal(queue.json.total, 1);
  assert.equal(queue.json.items[0].text, 'better answer');
  assert.equal(queue.json.items[0].studentEmail, student.email);
  assert.equal((await api('GET', '/admin/submissions', student.token)).status, 403);

  const review = await adm('PATCH', `/submissions/${queue.json.items[0].id}`, { feedback: 'Well done' });
  assert.equal(review.json.submission.status, 'reviewed');
  const lesson = await api('GET', `/lessons/${ids.assignment}`, student.token);
  assert.equal(lesson.json.lesson.submission.feedback, 'Well done');
});

test('quiz lesson shows the learner their own previous attempts', async () => {
  await api('POST', `/quizzes/${ids.quizDoc}/attempts`, student.token, { answers: [0] }); // fails
  await api('POST', `/quizzes/${ids.quizDoc}/attempts`, student.token, { answers: [1] }); // passes
  const lesson = await api('GET', `/lessons/${ids.quiz}`, student.token);
  assert.deepEqual(lesson.json.lesson.quiz.attempts.map((a: any) => a.passed), [true, false]); // newest first
});

test('free item: enrols at once without Stripe, and cannot be claimed twice', async () => {
  const free = await Course.create({ slug: 'free-one', title: 'Free One', priceCents: 0, status: 'published' });
  const first = await api('POST', '/checkout', outsider.token, { kind: 'course', itemId: String(free._id) });
  assert.equal(first.status, 201);
  assert.equal(first.json.free, true);
  assert.match(first.json.url, /\/my-learning$/);
  assert.equal((await Enrollment.findOne({ userId: outsider.id, itemId: free._id }))?.source, 'free');
  assert.equal(await Order.countDocuments({ userId: outsider.id }), 0);
  assert.equal((await api('POST', '/checkout', outsider.token, { kind: 'course', itemId: String(free._id) })).json.code, 'ALREADY_OWNED');

  // 1-49 cents can never be paid through Stripe, so it still cannot be sold or published
  await Lesson.create({ courseId: free._id, moduleId: ids.module, order: 1, title: 'F1', kind: 'article' });
  assert.equal((await adm('PATCH', `/courses/${free._id}`, { priceCents: 10 })).status, 422);
  assert.equal((await adm('PATCH', `/courses/${free._id}`, { priceCents: 0, status: 'published' })).status, 200);
});

test('deleting a lesson with enrolled students needs ?confirm=1 and then erases their progress', async () => {
  const doomed = await Lesson.create({ courseId, moduleId: ids.module, order: 9, title: 'Doomed', kind: 'article', body: 'x' });
  await LessonProgress.create({ userId: student.id, courseId, lessonId: doomed._id, completed: true });

  const blocked = await adm('DELETE', `/lessons/${doomed._id}`);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.code, 'HAS_STUDENTS');
  assert.ok(await Lesson.exists({ _id: doomed._id }));

  assert.equal((await adm('DELETE', `/lessons/${doomed._id}?confirm=1`)).status, 200);
  assert.equal(await LessonProgress.countDocuments({ lessonId: doomed._id }), 0);

  const lone = await Course.create({ slug: 'no-students', title: 'No Students', priceCents: 5000 });
  const m = await CourseModule.create({ courseId: lone._id, title: 'M', order: 1 });
  const l = await Lesson.create({ courseId: lone._id, moduleId: m._id, order: 1, title: 'L', kind: 'article' });
  assert.equal((await adm('DELETE', `/lessons/${l._id}`)).status, 200); // nobody enrolled: no confirm needed
});

test('studio ban: suspends a student at once, never an admin or yourself', async () => {
  assert.equal((await adm('POST', `/students/${student.id}/ban`, { banned: true })).status, 200);
  assert.equal((await api('GET', '/me/enrollments', student.token)).status, 403); // requireAuth re-reads the flag
  assert.equal((await adm('POST', `/students/${student.id}/ban`, { banned: false })).status, 200);
  assert.equal((await api('GET', '/me/enrollments', student.token)).status, 200);
  assert.equal((await adm('POST', `/students/${admin.id}/ban`, { banned: true })).status, 400);
  assert.equal((await api('POST', `/admin/students/${student.id}/ban`, student.token, { banned: true })).status, 403);
  assert.equal((await User.findById(admin.id))?.banned, false);
});

test('orders: buyer history lists paid orders only; studio refund revokes access once', async () => {
  const paid = await Order.create({
    userId: student.id, items: [{ kind: 'course', itemId: courseId, title: 'Gaps', priceCents: 5000 }], amountCents: 5000, currency: 'eur',
    status: 'paid', paidAt: new Date(), paymentRef: 'pi_gaps', invoiceRef: 'in_gaps', providerRef: 'cs_gaps',
  });
  await Order.create({ userId: student.id, items: [{ kind: 'course', itemId: courseId, title: 'Gaps', priceCents: 5000 }], amountCents: 5000, currency: 'eur', status: 'pending', providerRef: 'cs_pending' });
  await Enrollment.updateOne({ userId: student.id, itemId: courseId }, { orderId: paid._id });

  const list = await api('GET', '/me/orders', student.token);
  assert.deepEqual(list.json.orders.map((o: any) => o.id), [String(paid._id)]);
  assert.equal(list.json.orders[0].hasInvoice, true);
  assert.equal((await api('GET', '/me/orders', outsider.token)).json.orders.length, 0);

  (stripe.invoices as any).retrieve = () => Promise.resolve({ invoice_pdf: 'https://stripe.test/inv.pdf' });
  assert.equal((await api('GET', `/me/orders/${paid._id}/invoice`, student.token)).json.url, 'https://stripe.test/inv.pdf');
  assert.equal((await api('GET', `/me/orders/${paid._id}/invoice`, outsider.token)).status, 404); // someone else's order

  let refunds = 0;
  (stripe.refunds as any).create = () => { refunds += 1; return Promise.resolve({ id: 're_1' }); };
  assert.equal((await api('POST', `/admin/orders/${paid._id}/refund`, student.token)).status, 403);
  assert.equal((await adm('POST', `/orders/${paid._id}/refund`)).status, 200);
  assert.equal((await Order.findById(paid._id))?.status, 'refunded');
  assert.ok((await Enrollment.findOne({ userId: student.id, itemId: courseId }))?.revokedAt);
  assert.equal((await adm('POST', `/orders/${paid._id}/refund`)).status, 409); // a second click never refunds twice
  assert.equal(refunds, 1);
});

test('playbook lesson: structured fields, module label and narration round-trip; unsafe links are refused', async () => {
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 1)]);
  const form = new FormData();
  form.append('file', new Blob([mp3]), 'narration.mp3');
  const up = await env.call('POST', '/api/academy/admin/uploads/audio', { token: admin.token, raw: form });
  assert.equal(up.status, 201);
  assert.equal(up.json.asset.mime, 'audio/mpeg');
  const bad = new FormData();
  bad.append('file', new Blob([Buffer.alloc(64, 9)]), 'fake.mp3');
  assert.equal((await env.call('POST', '/api/academy/admin/uploads/audio', { token: admin.token, raw: bad })).status, 415); // not really an mp3

  const mod = await adm('POST', `/courses/${courseId}/modules`, { title: 'How it works', number: '00', promise: 'Draw the machine.' });
  assert.equal(mod.status, 201);
  const made = await adm('POST', `/modules/${mod.json.module._id}/lessons`, {
    kind: 'article', title: 'Three layers', hook: 'Hook', points: ['**Layer 1** one'], mistake: 'Oops', checklist: ['a', 'b'],
    sources: [{ title: 'Law', url: 'https://example.com/law' }], audioAssetId: up.json.asset.id,
  });
  assert.equal(made.status, 201);
  assert.equal((await adm('POST', `/modules/${mod.json.module._id}/lessons`, { kind: 'article', title: 'X', sources: [{ title: 'Evil', url: 'javascript:alert(1)' }] })).status, 400);
  assert.equal((await adm('POST', `/modules/${mod.json.module._id}/lessons`, { kind: 'quiz', title: 'Q', audioAssetId: up.json.asset.id })).status, 400);

  const lesson = (await api('GET', `/lessons/${made.json.lesson._id}`, admin.token)).json.lesson;
  assert.equal(lesson.hook, 'Hook');
  assert.deepEqual(lesson.checklist, ['a', 'b']);
  assert.equal(lesson.sources[0].url, 'https://example.com/law');
  assert.deepEqual([lesson.module.number, lesson.module.position, lesson.module.lessonCount], ['00', 1, 1]);
  assert.equal((await env.call('GET', lesson.audio.url)).status, 200); // signed narration really streams
  assert.equal((await env.call('GET', `/api/academy/media/${up.json.asset.id}`)).status, 401); // and is not public
  assert.equal((await adm('DELETE', `/uploads/${up.json.asset.id}`)).status, 409); // in use by the lesson
});

test('checklist ticks are saved per learner and the module check count reaches the curriculum', async () => {
  await Enrollment.updateOne({ userId: student.id, itemId: courseId }, { $unset: { revokedAt: 1 } }); // the refund test above revoked it
  await api('POST', `/lessons/${ids.article}/progress`, student.token, { checks: [2, 0, 2] });
  assert.deepEqual((await api('GET', `/lessons/${ids.article}`, student.token)).json.lesson.progress.checks, [0, 2]);
  assert.equal((await api('POST', `/lessons/${ids.article}/progress`, student.token, { checks: [99] })).status, 400);
  const tree = (await api('GET', '/learn/gaps', student.token)).json;
  const check = tree.modules.flatMap((m: any) => m.lessons).find((l: any) => l.kind === 'quiz');
  assert.equal(check.questionCount, 1);
  const m1 = tree.modules[0];
  assert.equal(m1.lessonCount, m1.lessons.filter((l: any) => l.kind !== 'quiz').length);
});

test('lesson downloads: PDF only, saved via a signed link, learner-only, blocks asset deletion', async () => {
  const pdf = new FormData();
  pdf.append('file', new Blob([Buffer.from('%PDF-1.4\n%test')]), 'checklist.pdf');
  const up = await env.call('POST', '/api/academy/admin/uploads/pdf', { token: admin.token, raw: pdf });
  assert.equal(up.status, 201);
  const audio = new FormData();
  audio.append('file', new Blob([Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 1)])]), 'a.mp3');
  const mp3 = await env.call('POST', '/api/academy/admin/uploads/audio', { token: admin.token, raw: audio });

  const mod = `/modules/${ids.module}/lessons`;
  const files = [{ title: 'Document checklist', assetId: up.json.asset.id }];
  assert.equal((await adm('POST', mod, { kind: 'quiz', title: 'Q', downloads: files })).status, 400); // quizzes take none
  assert.equal((await adm('POST', mod, { kind: 'article', title: 'A', downloads: [{ title: 'x', assetId: mp3.json.asset.id }] })).status, 400); // not a PDF
  const made = await adm('POST', mod, { kind: 'article', title: 'With file', downloads: files });
  assert.equal(made.status, 201);

  const lesson = (await api('GET', `/lessons/${made.json.lesson._id}`, student.token)).json.lesson;
  assert.equal(lesson.downloads[0].title, 'Document checklist');
  assert.equal(lesson.downloads[0].size, up.json.asset.size);
  const file = await env.call('GET', lesson.downloads[0].url);
  assert.equal(file.status, 200);
  assert.equal((await env.call('GET', `/api/academy/media/${up.json.asset.id}`)).status, 401); // not public
  assert.equal((await api('GET', `/lessons/${made.json.lesson._id}`, outsider.token)).status, 403);
  assert.equal((await adm('DELETE', `/uploads/${up.json.asset.id}`)).status, 409); // in use

  assert.equal((await adm('PATCH', `/lessons/${made.json.lesson._id}`, { downloads: [] })).status, 200); // detach
  assert.equal((await adm('DELETE', `/uploads/${up.json.asset.id}`)).status, 200);
});
