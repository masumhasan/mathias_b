import { Router, Request, Response } from 'express';
import { asyncHandler } from '../../middleware/errorHandler';
import { BookCreateSchema, BookUpdateSchema, CourseCreateSchema, CourseUpdateSchema } from '../schemas';
import { createCourse, deleteCourse, getCourseAdmin, listCoursesAdmin, updateCourse } from '../services/admin/courseAdmin';
import { createBook, deleteBook, getBookAdmin, listBooksAdmin, updateBook } from '../services/admin/bookAdmin';
import { oid, parsePage } from '../lib/http';

/** Studio: courses and books. Mounted under /admin behind adminOnly. */
const router = Router();

router.get('/courses', asyncHandler(async (req: Request, res: Response) => {
  res.json(await listCoursesAdmin(parsePage(req.query)));
}));

router.post('/courses', asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json({ course: await createCourse(CourseCreateSchema.parse(req.body)) });
}));

router.get('/courses/:id', asyncHandler(async (req: Request, res: Response) => {
  res.json(await getCourseAdmin(oid(req.params.id, 'Course')));
}));

router.patch('/courses/:id', asyncHandler(async (req: Request, res: Response) => {
  res.json({ course: await updateCourse(oid(req.params.id, 'Course'), CourseUpdateSchema.parse(req.body)) });
}));

router.delete('/courses/:id', asyncHandler(async (req: Request, res: Response) => {
  await deleteCourse(oid(req.params.id, 'Course'));
  res.json({ deleted: true });
}));

router.get('/books', asyncHandler(async (req: Request, res: Response) => {
  res.json(await listBooksAdmin(parsePage(req.query)));
}));

router.post('/books', asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json({ book: await createBook(BookCreateSchema.parse(req.body)) });
}));

router.get('/books/:id', asyncHandler(async (req: Request, res: Response) => {
  res.json({ book: await getBookAdmin(oid(req.params.id, 'Book')) });
}));

router.patch('/books/:id', asyncHandler(async (req: Request, res: Response) => {
  res.json({ book: await updateBook(oid(req.params.id, 'Book'), BookUpdateSchema.parse(req.body)) });
}));

router.delete('/books/:id', asyncHandler(async (req: Request, res: Response) => {
  await deleteBook(oid(req.params.id, 'Book'));
  res.json({ deleted: true });
}));

export default router;
