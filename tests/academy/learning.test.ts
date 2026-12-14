import { startEnv, Env, TestUser } from './helpers'; // must stay first
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import { Types } from 'mongoose';
import { Course } from '../../src/academy/models/Course';
import { CourseModule } from '../../src/academy/models/Module';
import { Lesson } from '../../src/academy/models/Lesson';
import { Quiz, QuizAttempt } from '../../src/academy/models/Quiz';
import { MediaAsset } from '../../src/academy/models/MediaAsset';
import { Enrollment } from '../../src/academy/models/Enrollment';
import { gradeQuiz } from '../../src/academy/services/quizService';
import { storage } from '../../src/academy/storage';

/* eslint-disable @typescript-eslint/no-explicit-any */
let env: Env;
let student: TestUser;
let outsider: TestUser;
let admin: TestUser;
let courseId: Types.ObjectId;
const ids: Record<string, any> = {};
const VIDEO = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(32, 7)]);
const api = (m: string, u: string, token?: string, body?: unknown) => env.call(m, `/api/academy${u}`, { token, body });

before(async () => {
  env = await startEnv();
  [student, outsider, admin] = await Promise.all([env.makeUser('user'), env.makeUser('user'), env.makeUser('admin')]);

  const key = `video/${new Types.ObjectId()}.mp4`;
  const tmp = path.join(process.env.ACADEMY_UPLOAD_DIR as string, 'tmp-v');
  await fs.writeFile(tmp, VIDEO);
  await storage.adopt(tmp, key);
  const asset = await MediaAsset.create({ storageKey: key, originalName: 'v.mp4', mime: 'video/mp4', size: VIDEO.length, kind: 'video', status: 'published', ownerId: admin.id });

  courseId = (await Course.create({ slug: 'learn-me', title: 'Learn Me', priceCents: 5000, status: 'published' }))._id;
  const [m1, m2] = await CourseModule.create([
    { courseId, title: 'M1', order: 1 },
    { courseId, title: 'M2', order: 2 },
  ]);
  const mk = (moduleId: Types.ObjectId, order: number, extra: Record<string, unknown>) => Lesson.create({ courseId, moduleId, order, title: `L${order}`, ...extra });
  ids.video = (await mk(m1._id, 1, { kind: 'video', freePreview: true, assetId: asset._id, durationSec: 100 }))._id;
  ids.article = (await mk(m1._id, 2, { kind: 'article', body: 'ARTICLE-TEXT', durationSec: 50 }))._id;
  ids.quiz = (await mk(m1._id, 3, { kind: 'quiz' }))._id;
  ids.last = (await mk(m2._id, 1, { kind: 'article', body: 'LAST' }))._id;
  ids.quizDoc = (await Quiz.create({
    lessonId: ids.quiz, courseId, passMarkPct: 50,
    questions: [
      { prompt: 'Q1', options: ['a', 'b', 'c'], correctIndex: 2 },
      { prompt: 'Q2', options: ['x', 'y'], correctIndex: 0 },
    ],
  }))._id;
  await Enrollment.create({ userId: student.id, kind: 'course', itemId: courseId });
});
after(() => env.stop());

test('gradeQuiz: scoring, pass mark and input validation', () => {
  const quiz = { passMarkPct: 50, questions: [{ prompt: 'a', options: ['1', '2'], correctIndex: 1 }, { prompt: 'b', options: ['1', '2'], correctIndex: 0 }] };
  assert.deepEqual(gradeQuiz(quiz, [1, 0]), { scorePct: 100, passed: true });
  assert.deepEqual(gradeQuiz(quiz, [1, 1]), { scorePct: 50, passed: true });
  assert.deepEqual(gradeQuiz(quiz, [0, 1]), { scorePct: 0, passed: false });
  assert.throws(() => gradeQuiz(quiz, [1]), /Expected 2 answers/);
  assert.throws(() => gradeQuiz(quiz, [1, 5]), /does not exist/);
  assert.throws(() => gradeQuiz({ ...quiz, questions: [] }, []), /no questions/);
});

test('curriculum: enrolled and admin only, in module/lesson order', async () => {
  assert.equal((await api('GET', '/learn/learn-me')).status, 401);
  assert.equal((await api('GET', '/learn/learn-me', outsider.token)).status, 403);
  assert.equal((await api('GET', '/learn/nope', student.token)).status, 404);

  const r = await api('GET', '/learn/learn-me', student.token);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.modules.map((m: any) => m.lessons.map((l: any) => l.title)), [['L1', 'L2', 'L3'], ['L1']]);
  assert.equal(r.json.course.lessonCount, 4);
  assert.equal(r.json.course.progressPct, 0);
  assert.equal(r.json.course.resumeLessonId, String(ids.video));
  assert.equal((await api('GET', '/learn/learn-me', admin.token)).status, 200);
});

test('lesson: content for owners, nav links, signed video URL that really streams', async () => {
  const r = await api('GET', `/lessons/${ids.article}`, student.token);
  assert.equal(r.status, 200);
  assert.equal(r.json.lesson.body, 'ARTICLE-TEXT');
  assert.equal(r.json.lesson.prevLessonId, String(ids.video));
  assert.equal(r.json.lesson.nextLessonId, String(ids.quiz));

  const v = await api('GET', `/lessons/${ids.video}`, student.token);
  assert.equal(v.json.lesson.prevLessonId, null);
  const stream = await env.call('GET', v.json.lesson.video.url, { headers: { Range: 'bytes=0-3' } });
  assert.equal(stream.status, 206);

  assert.equal((await api('GET', `/lessons/${ids.last}`, student.token)).json.lesson.nextLessonId, null);
  assert.equal((await api('GET', '/lessons/bad-id', student.token)).status, 404);
});

test('lesson: locked for outsiders, free preview open to any signed-in user', async () => {
  assert.equal((await api('GET', `/lessons/${ids.article}`, outsider.token)).status, 403);
  const free = await api('GET', `/lessons/${ids.video}`, outsider.token);
  assert.equal(free.status, 200);
  assert.equal((await env.call('GET', free.json.lesson.video.url)).status, 200);
  // but the next locked lesson's media/body stays closed, and previews never record progress
  assert.equal((await api('POST', `/lessons/${ids.video}/progress`, outsider.token, { completed: true })).status, 403);
  await Course.updateOne({ _id: courseId }, { status: 'draft' });
  assert.equal((await api('GET', `/lessons/${ids.video}`, outsider.token)).status, 403); // draft hides previews
  await Course.updateOne({ _id: courseId }, { status: 'published' });
});

test('quiz payload never contains the answer key', async () => {
  const r = await api('GET', `/lessons/${ids.quiz}`, student.token);
  assert.equal(r.json.lesson.quiz.questions.length, 2);
  assert.ok(!r.body.toString().includes('correctIndex'));
});

test('progress: position, completion, reset, validation and course percent', async () => {
  const lesson = `/lessons/${ids.article}/progress`;
  assert.equal((await api('POST', lesson, student.token, {})).status, 400);
  assert.equal((await api('POST', lesson, student.token, { positionSec: -5 })).status, 400);
  assert.equal((await api('POST', lesson, student.token, { positionSec: 99999999 })).status, 400);
  assert.equal((await api('POST', '/lessons/bad/progress', student.token, { completed: true })).status, 404);

  const pos = await api('POST', lesson, student.token, { positionSec: 42 });
  assert.equal(pos.status, 200);
  assert.equal(pos.json.progress, null); // a position ping skips the course totals

  const done = await api('POST', lesson, student.token, { completed: true });
  assert.equal(done.json.progress.completedCount, 1);
  assert.equal(done.json.progress.progressPct, 25);
  await api('POST', lesson, student.token, { completed: true }); // idempotent
  assert.equal(await Lesson.countDocuments({ courseId }), 4);

  const got = await api('GET', `/lessons/${ids.article}`, student.token);
  assert.deepEqual(got.json.lesson.progress, { completed: true, positionSec: 42, checks: [] });

  const list = await api('GET', '/me/enrollments', student.token);
  assert.equal(list.json.courses[0].progressPct, 25);
  assert.equal(list.json.courses[0].resumeLessonId, String(ids.article));

  const reset = await api('POST', lesson, student.token, { completed: false });
  assert.equal(reset.json.progress.completedCount, 0);
  await api('POST', lesson, student.token, { completed: true });
});

test('quiz attempts: fail does not complete, pass does, outsiders and bad input are refused', async () => {
  const url = `/quizzes/${ids.quizDoc}/attempts`;
  assert.equal((await api('POST', url, outsider.token, { answers: [2, 0] })).status, 403);
  assert.equal((await api('POST', url, student.token, { answers: [2] })).status, 400);
  assert.equal((await api('POST', url, student.token, { answers: [9, 0] })).status, 400);
  assert.equal((await api('POST', '/quizzes/nope/attempts', student.token, { answers: [0] })).status, 404);

  const fail = await api('POST', url, student.token, { answers: [0, 1] });
  assert.equal(fail.status, 201);
  assert.deepEqual([fail.json.result.scorePct, fail.json.result.passed], [0, false]);
  // the attempt response explains each question; only the lesson payload must never carry the key
  assert.deepEqual(fail.json.result.review.map((r: any) => r.correctIndex), [2, 0]);
  assert.equal((await api('GET', `/lessons/${ids.quiz}`, student.token)).json.lesson.progress.completed, false);

  const pass = await api('POST', url, student.token, { answers: [2, 1] }); // 50% meets the 50% mark
  assert.equal(pass.json.result.passed, true);
  assert.equal((await api('GET', `/lessons/${ids.quiz}`, student.token)).json.lesson.progress.completed, true);
  assert.equal(await QuizAttempt.countDocuments({ userId: student.id }), 2); // unlimited retakes are stored
});

test('revoked enrolment closes the player at once', async () => {
  await Enrollment.updateOne({ userId: student.id, itemId: courseId }, { revokedAt: new Date() });
  assert.equal((await api('GET', '/learn/learn-me', student.token)).status, 403);
  assert.equal((await api('GET', `/lessons/${ids.article}`, student.token)).status, 403);
  assert.equal((await api('POST', `/lessons/${ids.article}/progress`, student.token, { completed: true })).status, 403);
  await Enrollment.updateOne({ userId: student.id, itemId: courseId }, { $unset: { revokedAt: 1 } });
});
