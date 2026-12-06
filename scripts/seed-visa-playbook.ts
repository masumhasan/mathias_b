/**
 * Creates "The German National Visa Playbook" in the academy from the client's static sample
 * (euvisaadvice/mathiashtml): 8 modules, 27 lessons, a 3-question module check per module and the
 * narration for module 00. It goes through the real studio services, so it follows the same rules as
 * the Studio does (validation, asset checks, publish rules).
 *
 *   npm run seed:playbook -- --yes
 *
 * It writes to the database named by MONGODB_URL in .env (and copies the MP3s into the upload folder),
 * so it refuses to run without --yes and prints the target first. Running it twice does nothing.
 */
import 'dotenv/config';
import fs from 'fs/promises';
import path from 'path';
import vm from 'vm';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { User } from '../src/models/User';
import { Course } from '../src/academy/models/Course';
import { CourseCreateSchema, LessonCreateSchema, ModuleSchema, QuizSchema } from '../src/academy/schemas';
import { createCourse, updateCourse } from '../src/academy/services/admin/courseAdmin';
import { createLesson, createModule, upsertQuiz } from '../src/academy/services/admin/curriculumAdmin';
import { registerUpload } from '../src/academy/services/admin/uploadAdmin';
import { INCOMING_DIR } from '../src/academy/middleware/upload';

const SAMPLE = path.resolve(__dirname, '..', '..', 'euvisaadvice', 'mathiashtml');
const SLUG = 'german-national-visa-playbook';

interface SampleLesson { id: string; title: string; hook: string; points: string[]; mistake: string; checklist: string[]; sources?: [string, string][] }
interface SampleModule { id: string; number: string; title: string; promise: string; minutes: number; lessons: SampleLesson[]; quiz?: { q: string; a: string[]; correct: number; why: string }[] }

/** The sample's inline HTML (b, i, code only) as the Markdown the lesson player renders. */
const md = (html: string): string =>
  html
    .replace(/<b>([\s\S]*?)<\/b>/g, '**$1**')
    .replace(/<i>([\s\S]*?)<\/i>/g, '*$1*')
    .replace(/<code>([\s\S]*?)<\/code>/g, '`$1`');

const DISCLAIMER =
  'General information only. EU Visa Advice provides consulting and general information on German and EU immigration procedures. ' +
  'This course is not individual legal advice, does not create an attorney–client relationship and cannot replace advice on your specific case. ' +
  'Rules, fees, processing times and portal features differ by mission and change frequently — always verify on the website of the mission responsible for you before you act.';

async function loadModules(): Promise<SampleModule[]> {
  const sandbox: { window: Record<string, SampleModule[]> } = { window: {} };
  vm.createContext(sandbox);
  for (const f of ['course-data-a.js', 'course-data-b.js']) vm.runInContext(await fs.readFile(path.join(SAMPLE, 'js', f), 'utf8'), sandbox);
  return [...sandbox.window.COURSE_A, ...sandbox.window.COURSE_B];
}

async function main(): Promise<void> {
  if (!process.argv.includes('--yes')) {
    console.error('This writes a course and audio files to the database in MONGODB_URL. Re-run with --yes to continue.'); // eslint-disable-line no-console
    process.exit(1);
  }
  await connectDatabase();
  const log = (m: string): void => console.log(m); // eslint-disable-line no-console
  log(`Database: ${mongoose.connection.host}/${mongoose.connection.name}`);

  if (await Course.exists({ slug: SLUG })) {
    log(`"${SLUG}" already exists. Nothing to do.`);
    return;
  }
  const admin = await User.findOne({ role: 'admin' }).select('_id');
  if (!admin) throw new Error('No admin account found to own the uploads.');

  const modules = await loadModules();
  const lessonCount = modules.reduce((n, m) => n + m.lessons.length, 0);

  const course = await createCourse(
    CourseCreateSchema.parse({
      title: 'The German National Visa Playbook',
      slug: SLUG,
      categories: ['germany', 'national-visa'],
      format: 'video',
      priceCents: 0, // set the real price in the Studio; 0 means free enrolment
      landing: {
        overline: 'Self-paced course',
        subtitle: 'A step-by-step course on the German national visa: the Consular Services Portal, appointments, the document file, the decision — and what to do when it stalls.',
        lead: 'From the Consular Services Portal to the day your residence permit is in your hand — the sequence, the deadlines and the mistakes that quietly cost people months.',
        language: 'English',
        specs: [`${modules.length} modules`, `${lessonCount} lessons`, 'A module check after every module', 'Narrated audio for module 00', 'Checklists and official sources in every lesson'],
        outcomes: [
          { title: 'Know who decides', text: 'Read the actual chain of decision-makers behind your file — mission, external service provider, immigration office, Federal Employment Agency — and know which one is holding it.' },
          { title: 'File without errors', text: 'Register, file and submit through the Consular Services Portal without the errors that make an application legally ineffective.' },
          { title: 'A file that passes first time', text: 'Assemble a document file that survives a formal completeness check the first time.' },
          { title: 'Act when it stalls', text: 'Act correctly when the file stalls, when a document is questioned, or when the visa is refused.' },
        ],
        instructor: { name: 'EU Visa Advice', title: 'Consulting on German and EU immigration procedures' },
        legalNotice: DISCLAIMER,
      },
    }),
  );
  log(`Course created: ${course.slug}`);

  for (const m of modules) {
    const mod = await createModule(course._id, ModuleSchema.parse({ title: m.title, number: m.number, promise: m.promise }));
    const perLesson = Math.round((m.minutes * 60) / m.lessons.length); // the sample only gives minutes per module

    for (const l of m.lessons) {
      let audioAssetId: string | undefined;
      const mp3 = path.join(SAMPLE, `${l.id}.mp3.mpeg`);
      if (await fs.stat(mp3).then(() => true, () => false)) {
        await fs.mkdir(INCOMING_DIR, { recursive: true });
        const tmp = path.join(INCOMING_DIR, `seed-${l.id}`);
        await fs.copyFile(mp3, tmp); // adopt() moves the file; keep the client's original
        const asset = await registerUpload('audio', { path: tmp, originalname: `${l.id}.mp3`, size: (await fs.stat(tmp)).size } as Express.Multer.File, admin._id);
        audioAssetId = String(asset._id);
        log(`  audio attached: ${l.id}`);
      }
      await createLesson(
        mod._id,
        LessonCreateSchema.parse({
          kind: 'article',
          title: l.title,
          durationSec: perLesson,
          hook: md(l.hook),
          points: l.points.map(md),
          mistake: md(l.mistake),
          checklist: l.checklist.map(md),
          sources: (l.sources ?? []).map(([title, url]) => ({ title, url })),
          audioAssetId,
        }),
      );
    }

    if (m.quiz?.length) {
      const check = await createLesson(mod._id, LessonCreateSchema.parse({ kind: 'quiz', title: 'Module check' }) // no duration: the sample's minutes cover the lessons only);
      await upsertQuiz(
        check._id,
        QuizSchema.parse({ passMarkPct: 67, questions: m.quiz.map((q) => ({ prompt: q.q, options: q.a, correctIndex: q.correct, why: q.why })) }),
      );
    }
    log(`Module ${m.number}: ${m.title} (${m.lessons.length} lessons)`);
  }

  await updateCourse(course._id, { status: 'published' });
  log(`Published. Open /courses/${SLUG}`);
}

main()
  .catch((err) => {
    console.error(err); // eslint-disable-line no-console
    process.exitCode = 1;
  })
  .finally(() => disconnectDatabase());
