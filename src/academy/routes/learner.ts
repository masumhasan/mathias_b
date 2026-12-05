import { Router, Request, Response } from 'express';
import { asyncHandler, createError } from '../../middleware/errorHandler';
import { authed } from '../middleware/auth';
import { AttemptSchema, CheckoutSchema, ProgressSchema, SubmissionSchema } from '../schemas';
import { checkoutLimiter, quizLimiter } from '../middleware/limits';
import { createCheckout, getInvoiceUrl, getOrderForUser, listOrdersForUser } from '../services/checkoutService';
import { getCertificate, listMyEnrollments } from '../services/learnService';
import { submitAssignment } from '../services/submissionService';
import { getLearnCurriculum, getLesson, recordProgress } from '../services/lessonService';
import { submitAttempt } from '../services/quizService';
import { Lesson } from '../models/Lesson';
import { hasEnrollment, isAdmin } from '../services/accessService';
import { streamAsset } from '../services/mediaService';
import { Book } from '../models/Book';
import { MediaAsset } from '../models/MediaAsset';
import { oid } from '../lib/http';

// requireAuth is applied per route, never router-wide, so unknown URLs still 404.
const router = Router();
const uid = (req: Request): string => req.userId as string;

/** POST /api/academy/checkout { kind, itemId } -> { url } to redirect the browser to Stripe. */
router.post(
  '/checkout',
  authed,
  checkoutLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const { kind, itemId } = CheckoutSchema.parse(req.body);
    res.status(201).json(await createCheckout(uid(req), kind, oid(itemId, 'Item')));
  }),
);

router.get(
  '/me/orders',
  authed,
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ orders: await listOrdersForUser(uid(req)) });
  }),
);

router.get(
  '/me/orders/:orderId/invoice',
  authed,
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ url: await getInvoiceUrl(uid(req), oid(req.params.orderId, 'Order')) });
  }),
);

router.get(
  '/me/orders/:orderId',
  authed,
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ order: await getOrderForUser(uid(req), oid(req.params.orderId, 'Order')) });
  }),
);

router.get(
  '/me/enrollments',
  authed,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await listMyEnrollments(uid(req)));
  }),
);

router.get(
  '/learn/:slug',
  authed,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await getLearnCurriculum(uid(req), req.params.slug.toLowerCase()));
  }),
);

router.get(
  '/learn/:slug/certificate',
  authed,
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ certificate: await getCertificate(uid(req), req.params.slug.toLowerCase()) });
  }),
);

async function loadLesson(id: string) {
  const lesson = await Lesson.findById(oid(id, 'Lesson'));
  if (!lesson) throw createError('Lesson not found.', 404);
  return lesson;
}

router.get(
  '/lessons/:id',
  authed,
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ lesson: await getLesson(uid(req), await loadLesson(req.params.id)) });
  }),
);

router.post(
  '/lessons/:id/progress',
  authed,
  asyncHandler(async (req: Request, res: Response) => {
    const input = ProgressSchema.parse(req.body);
    const lesson = await loadLesson(req.params.id);
    // A quiz is completed by passing it (submitAttempt), never by a direct call.
    if (lesson.kind === 'quiz') throw createError('Quiz lessons are completed by passing the quiz.', 400);
    res.json({ progress: await recordProgress(uid(req), lesson, input) });
  }),
);

router.post(
  '/lessons/:id/submission',
  authed,
  asyncHandler(async (req: Request, res: Response) => {
    const { text } = SubmissionSchema.parse(req.body);
    res.status(201).json({ submission: await submitAssignment(uid(req), await loadLesson(req.params.id), text) });
  }),
);

router.post(
  '/quizzes/:id/attempts',
  authed,
  quizLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const { answers } = AttemptSchema.parse(req.body);
    res.status(201).json({ result: await submitAttempt(uid(req), oid(req.params.id, 'Quiz'), answers) });
  }),
);

/** Purchased books only. Looked up regardless of publish status: buyers keep their file. */
router.get(
  '/books/:slug/download',
  authed,
  asyncHandler(async (req: Request, res: Response) => {
    const book = await Book.findOne({ slug: req.params.slug.toLowerCase() });
    if (!book) throw createError('Book not found.', 404);
    if (!(await hasEnrollment(uid(req), 'book', book._id)) && !(await isAdmin(uid(req)))) {
      throw createError('Purchase this book to download it.', 403);
    }
    const asset = book.pdfAssetId && (await MediaAsset.findById(book.pdfAssetId));
    if (!asset) throw createError('This book has no file yet.', 404);
    await streamAsset(req, res, asset, { download: true });
  }),
);

export default router;
