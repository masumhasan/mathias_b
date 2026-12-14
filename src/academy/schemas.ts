import { z } from 'zod';

const str = (max: number) => z.string().trim().max(max);
const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens.').max(80);
const money = z.number().int().min(0).max(10_000_000); // minor units (cents)
const objectId = z.string().min(1).max(40);

// ── learner ──────────────────────────────────────────────────────────────────
export const CheckoutSchema = z.object({
  kind: z.enum(['course', 'book']),
  itemId: objectId,
  /** Buyer ticked the terms + immediate-access/withdrawal box. Required for paid items only. */
  acceptedTerms: z.boolean().optional(),
});

export const ProgressSchema = z
  .object({
    completed: z.boolean().optional(),
    positionSec: z.number().int().min(0).max(86_400).optional(),
    checks: z.array(z.number().int().min(0).max(49)).max(50).optional(),
  })
  .refine((v) => v.completed !== undefined || v.positionSec !== undefined || v.checks !== undefined, { message: 'Nothing to update.' });

export const SubmissionSchema = z.object({ text: str(10_000).min(1) });

export const AttemptSchema = z.object({
  answers: z.array(z.number().int().min(0).max(50)).min(1).max(200),
});

// ── studio: courses ──────────────────────────────────────────────────────────
export const LandingSchema = z.object({
  overline: str(100).optional(),
  subtitle: str(300).optional(),
  lead: str(2000).optional(),
  language: str(50).optional(),
  specs: z.array(str(100)).max(20).optional(),
  outcomes: z.array(z.object({ title: str(150), text: str(600) })).max(12).optional(),
  prerequisites: z.array(z.object({ label: str(150), text: str(600) })).max(12).optional(),
  faqs: z.array(z.object({ question: str(300), answer: str(2000) })).max(30).optional(),
  instructor: z.object({ name: str(120), title: str(150).optional(), location: str(120).optional(), bio: str(2000).optional() }).optional(),
  legalNotice: str(2000).optional(),
});

const CourseFields = {
  title: str(200).min(1),
  slug: slug.optional(),
  categories: z.array(str(50).min(1)).max(10),
  format: z.enum(['video', 'ebook']),
  priceCents: money,
  listPriceCents: money.nullable(),
  currency: z.string().length(3).toLowerCase(),
  coverAssetId: objectId.nullable(),
  landing: LandingSchema,
  status: z.enum(['draft', 'published']),
  featured: z.boolean(),
};

export const CourseCreateSchema = z.object({
  ...CourseFields,
  categories: CourseFields.categories.default([]),
  format: CourseFields.format.default('video'),
  currency: CourseFields.currency.default('eur'),
}).omit({ status: true }).partial({ listPriceCents: true, coverAssetId: true, landing: true, featured: true }); // new courses are always drafts; publishing goes through the guarded update

export const CourseUpdateSchema = z.object(CourseFields).partial();

// ── studio: curriculum ───────────────────────────────────────────────────────
export const ModuleSchema = z.object({ title: str(200).min(1), freePreview: z.boolean().optional(), number: str(10).optional(), promise: str(500).optional() });
export const ModuleUpdateSchema = ModuleSchema.partial();

export const LessonCreateSchema = z.object({
  kind: z.enum(['video', 'article', 'quiz', 'assignment']),
  title: str(200).min(1),
  freePreview: z.boolean().optional(),
  durationSec: z.number().int().min(0).max(86_400).optional(),
  body: z.string().max(60_000).optional(),
  assetId: objectId.nullable().optional(),
  audioAssetId: objectId.nullable().optional(),
  hook: str(2000).optional(),
  points: z.array(str(2000).min(1)).max(30).optional(),
  mistake: str(2000).optional(),
  checklist: z.array(str(500).min(1)).max(30).optional(),
  // http(s) only: these become links, and z.string().url() alone would accept javascript:
  sources: z.array(z.object({ title: str(300).min(1), url: z.string().trim().max(500).regex(/^https?:\/\//i, 'Use a full http(s) link.') })).max(30).optional(),
  downloads: z.array(z.object({ title: str(200).min(1), assetId: objectId })).max(20).optional(),
});
export const LessonUpdateSchema = LessonCreateSchema.omit({ kind: true }).partial();

export const ReorderSchema = z.object({ ids: z.array(objectId).min(1).max(500) });

export const QuizSchema = z.object({
  passMarkPct: z.number().int().min(1).max(100).default(70),
  questions: z
    .array(
      z
        .object({ prompt: str(1000).min(1), options: z.array(str(500).min(1)).min(2).max(8), correctIndex: z.number().int().min(0), why: str(1000).optional() })
        .refine((q) => q.correctIndex < q.options.length, { message: 'correctIndex must point at an option.' }),
    )
    .min(1)
    .max(100),
});

// ── studio: books, people, uploads ───────────────────────────────────────────
const BookFields = {
  title: str(200).min(1),
  slug: slug.optional(),
  description: str(5000),
  chapters: z.array(z.object({ title: str(200).min(1), summary: str(1000).optional() })).max(100),
  exhibits: z.array(z.object({ title: str(200).min(1) })).max(200),
  priceCents: money,
  currency: z.string().length(3).toLowerCase(),
  coverAssetId: objectId.nullable(),
  pdfAssetId: objectId.nullable(),
  status: z.enum(['draft', 'published']),
};
export const BookCreateSchema = z.object({
  ...BookFields,
  description: BookFields.description.default(''),
  chapters: BookFields.chapters.default([]),
  exhibits: BookFields.exhibits.default([]),
  currency: BookFields.currency.default('eur'),
}).omit({ status: true }).partial({ coverAssetId: true, pdfAssetId: true });
export const BookUpdateSchema = z.object(BookFields).partial();

export const FeedbackSchema = z.object({ feedback: str(5000).min(1) });
export const BanSchema = z.object({ banned: z.boolean() });
export const SubmissionQuery = z.object({ status: z.enum(['submitted', 'reviewed']).optional() });

export const GrantSchema = z.object({
  email: z.string().email().toLowerCase().trim(),
  kind: z.enum(['course', 'book']),
  itemId: objectId,
});

export const ListQuery = z.object({
  q: str(100).optional(),
  status: z.enum(['pending', 'paid', 'refunded', 'failed', 'disputed']).optional(),
  kind: z.enum(['video', 'pdf', 'image', 'audio']).optional(),
});
