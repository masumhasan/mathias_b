/**
 * LOCAL TEST SERVER. Not part of the product, not compiled into dist/, never run in production.
 *
 *   npm run dev:local
 *
 * Starts the real API on http://localhost:5055 against a throwaway in-memory MongoDB, creates one
 * account per role, and builds a small demo catalog through the real studio services.
 * Everything vanishes when you stop it. It never loads .env, so it cannot touch the live database.
 *
 * Optional: give it a Stripe TEST key to try checkout (live keys are refused):
 *   STRIPE_SECRET_KEY=sk_test_... npm run dev:local
 */
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const PORT = Number(process.env.LOCAL_PORT ?? 5055);
const stripeKey = process.env.STRIPE_SECRET_KEY ?? 'sk_test_local_placeholder';
if (stripeKey.startsWith('sk_live')) {
  console.error('Refusing to start: a LIVE Stripe key is set. Use a test key.'); // eslint-disable-line no-console
  process.exit(1);
}

process.env.JWT_SECRET = 'local-dev-only-secret';
process.env.STRIPE_SECRET_KEY = stripeKey;
process.env.STRIPE_WEBHOOK_SECRET ??= 'whsec_local_placeholder';
process.env.FRONTEND_URL ??= 'http://localhost:3000';
process.env.STORAGE_DRIVER = 'memory'; // uploads stay in RAM, never in the real R2 bucket
process.env.ACADEMY_UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'academy-local-'));
process.env.SUPERADMIN_PASSWORD = 'LocalAdmin#2026'; // throwaway DB only; must match ACCOUNTS.admin below
delete process.env.MONGODB_URL;

/** Accounts for manual testing. These exist only inside this throwaway database. */
const ACCOUNTS = {
  admin: { email: 'mathiasschulze@me.com', password: 'LocalAdmin#2026', note: 'studio admin (created by the real seedSuperAdmin)' },
  student: { email: 'student@academy.test', password: 'Student#2026', note: 'owns the demo course and the demo book' },
  visitor: { email: 'visitor@academy.test', password: 'Visitor#2026', note: 'signed in, owns nothing' },
};

async function main(): Promise<void> {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'academy_local' });

  const { default: app } = await import('../src/app');
  const { User } = await import('../src/models/User');
  const { seedSuperAdmin } = await import('../src/services/seedAdminService');
  const { createCourse, updateCourse } = await import('../src/academy/services/admin/courseAdmin');
  const { createModule, createLesson, upsertQuiz } = await import('../src/academy/services/admin/curriculumAdmin');
  const { createBook, updateBook } = await import('../src/academy/services/admin/bookAdmin');
  const { registerUpload } = await import('../src/academy/services/admin/uploadAdmin');
  const { grantAccess } = await import('../src/academy/services/admin/peopleAdmin');
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

  await seedSuperAdmin();
  const admin = await User.findOne({ email: ACCOUNTS.admin.email });
  for (const a of [ACCOUNTS.student, ACCOUNTS.visitor]) {
    await User.create({
      email: a.email, passwordHash: await bcrypt.hash(a.password, 10),
      role: 'user', firstName: a.email.split('@')[0], lastName: 'Tester', emailVerified: true,
    });
  }
  const adminId = admin?._id as mongoose.Types.ObjectId;

  // Demo catalog, built the same way the studio would build it.
  const course = await createCourse({ title: '[LOCAL DEMO] Visa Basics', priceCents: 9900, categories: ['visa'], format: 'video', landing: { subtitle: 'Local test data' } });
  const m1 = await createModule(course._id, { title: 'Module 1' });
  const m2 = await createModule(course._id, { title: 'Module 2' });
  await createLesson(m1._id, { kind: 'article', title: 'Free preview article', body: 'Anyone signed in can read this.', freePreview: true, durationSec: 120 });
  await createLesson(m1._id, { kind: 'article', title: 'Locked article', body: 'Only owners can read this.', durationSec: 300 });
  const quizLesson = await createLesson(m2._id, { kind: 'quiz', title: 'Module 1 check' });
  await upsertQuiz(quizLesson._id, { passMarkPct: 50, questions: [
    { prompt: 'Which is the capital of Germany?', options: ['Munich', 'Berlin', 'Hamburg'], correctIndex: 1 },
    { prompt: 'Is 2 + 2 equal to 4?', options: ['Yes', 'No'], correctIndex: 0 },
  ] });
  await updateCourse(course._id, { status: 'published' });

  const pdfPath = path.join(process.env.ACADEMY_UPLOAD_DIR, 'demo.pdf');
  fs.writeFileSync(pdfPath, '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
  const pdf = await registerUpload('pdf', { path: pdfPath, size: fs.statSync(pdfPath).size, originalname: 'demo-book.pdf' } as Express.Multer.File, adminId);
  const book = await createBook({ title: '[LOCAL DEMO] Visa Playbook', priceCents: 2900, description: 'Local test data', chapters: [{ title: 'Chapter 1' }], exhibits: [], currency: 'eur', pdfAssetId: pdf.id as string });
  await updateBook(book._id, { status: 'published' });

  await grantAccess(String(adminId), ACCOUNTS.student.email, 'course', course._id);
  await grantAccess(String(adminId), ACCOUNTS.student.email, 'book', book._id);

  http.createServer(app).listen(PORT, () => {
    /* eslint-disable no-console */
    console.log(`\nAcademy API (local, in-memory data) on http://localhost:${PORT}/api/academy`);
    console.log('Point the frontend at it with NEXT_PUBLIC_BACKEND_URL=http://localhost:' + PORT + '\n');
    for (const [role, a] of Object.entries(ACCOUNTS)) console.log(`  ${role.padEnd(8)} ${a.email.padEnd(24)} ${a.password.padEnd(14)} ${a.note}`);
    console.log('\nCtrl+C to stop; all data is discarded.\n');
  });
}

main().catch((err) => {
  console.error(err); // eslint-disable-line no-console
  process.exit(1);
});
