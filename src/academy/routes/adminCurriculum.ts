import { Router, Request, Response } from 'express';
import { asyncHandler } from '../../middleware/errorHandler';
import { LessonCreateSchema, LessonUpdateSchema, ModuleSchema, ModuleUpdateSchema, QuizSchema, ReorderSchema } from '../schemas';
import {
  createLesson, createModule, deleteLesson, deleteModule, getQuizAdmin,
  reorderLessons, reorderModules, updateLesson, updateModule, upsertQuiz,
} from '../services/admin/curriculumAdmin';
import { oid } from '../lib/http';

/** Studio: modules, lessons and quizzes. Mounted under /admin behind adminOnly. */
const router = Router();

router.post('/courses/:id/modules', asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json({ module: await createModule(oid(req.params.id, 'Course'), ModuleSchema.parse(req.body)) });
}));

router.post('/courses/:id/modules/reorder', asyncHandler(async (req: Request, res: Response) => {
  await reorderModules(oid(req.params.id, 'Course'), ReorderSchema.parse(req.body).ids);
  res.json({ reordered: true });
}));

router.patch('/modules/:id', asyncHandler(async (req: Request, res: Response) => {
  res.json({ module: await updateModule(oid(req.params.id, 'Module'), ModuleUpdateSchema.parse(req.body)) });
}));

router.delete('/modules/:id', asyncHandler(async (req: Request, res: Response) => {
  await deleteModule(oid(req.params.id, 'Module'), req.query.confirm === '1');
  res.json({ deleted: true });
}));

router.post('/modules/:id/lessons', asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json({ lesson: await createLesson(oid(req.params.id, 'Module'), LessonCreateSchema.parse(req.body)) });
}));

router.post('/modules/:id/lessons/reorder', asyncHandler(async (req: Request, res: Response) => {
  await reorderLessons(oid(req.params.id, 'Module'), ReorderSchema.parse(req.body).ids);
  res.json({ reordered: true });
}));

router.patch('/lessons/:id', asyncHandler(async (req: Request, res: Response) => {
  res.json({ lesson: await updateLesson(oid(req.params.id, 'Lesson'), LessonUpdateSchema.parse(req.body)) });
}));

router.delete('/lessons/:id', asyncHandler(async (req: Request, res: Response) => {
  await deleteLesson(oid(req.params.id, 'Lesson'), req.query.confirm === '1');
  res.json({ deleted: true });
}));

router.get('/lessons/:id/quiz', asyncHandler(async (req: Request, res: Response) => {
  res.json({ quiz: await getQuizAdmin(oid(req.params.id, 'Lesson')) });
}));

/** Create or replace the quiz for a quiz-kind lesson. */
router.patch('/lessons/:id/quiz', asyncHandler(async (req: Request, res: Response) => {
  res.json({ quiz: await upsertQuiz(oid(req.params.id, 'Lesson'), QuizSchema.parse(req.body)) });
}));

export default router;
