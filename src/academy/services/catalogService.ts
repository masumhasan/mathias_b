import type { Types } from 'mongoose';
import { Course } from '../models/Course';
import { CourseModule } from '../models/Module';
import { Lesson } from '../models/Lesson';
import { Book, IBook } from '../models/Book';
import { coverUrls } from './mediaService';
import { createError } from '../../middleware/errorHandler';
import { escapeRegex, Page } from '../lib/http';

interface CourseFilter {
  category?: string;
  q?: string;
}

export async function lessonStats(courseIds: Types.ObjectId[]) {
  const rows = await Lesson.aggregate<{ _id: Types.ObjectId; lessons: number; teaching: number; seconds: number }>([
    { $match: { courseId: { $in: courseIds } } },
    {
      $group: {
        _id: '$courseId',
        lessons: { $sum: 1 }, // every step, module checks included: the denominator of a learner's progress
        teaching: { $sum: { $cond: [{ $eq: ['$kind', 'quiz'] }, 0, 1] } }, // what the catalog calls "lessons"
        seconds: { $sum: '$durationSec' },
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), r]));
}

/** Published courses only. Counts come from one aggregate, not one query per card. */
export async function listCourses(filter: CourseFilter, { skip, limit }: Page) {
  const match: Record<string, unknown> = { status: 'published' };
  if (filter.category) match.categories = filter.category;
  if (filter.q) match.title = { $regex: escapeRegex(filter.q), $options: 'i' };

  const [courses, total] = await Promise.all([
    Course.find(match).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Course.countDocuments(match),
  ]);
  const [stats, cover] = await Promise.all([lessonStats(courses.map((c) => c._id)), coverUrls(courses.map((c) => c.coverAssetId))]);

  const items = courses.map((c) => ({
    id: c._id,
    slug: c.slug,
    title: c.title,
    categories: c.categories,
    format: c.format,
    featured: !!c.featured,
    priceCents: c.priceCents,
    listPriceCents: c.listPriceCents ?? null,
    currency: c.currency,
    coverUrl: cover(c.coverAssetId),
    overline: c.landing?.overline ?? null,
    subtitle: c.landing?.subtitle ?? null,
    lessonCount: stats.get(String(c._id))?.teaching ?? 0,
    durationSec: stats.get(String(c._id))?.seconds ?? 0,
  }));
  return { items, total };
}

/**
 * Public course page. The curriculum exposes titles and free-preview flags
 * only: no lesson body, no asset ids, no media URLs for any lesson.
 */
export async function getCourseDetail(slug: string) {
  const course = await Course.findOne({ slug, status: 'published' }).lean();
  if (!course) throw createError('Course not found.', 404);

  const [modules, lessons, cover] = await Promise.all([
    CourseModule.find({ courseId: course._id }).sort({ order: 1 }).lean(),
    Lesson.find({ courseId: course._id }).sort({ order: 1 }).select('moduleId kind title order freePreview durationSec').lean(),
    coverUrls([course.coverAssetId]),
  ]);

  const byModule = new Map<string, typeof lessons>();
  for (const l of lessons) byModule.set(String(l.moduleId), [...(byModule.get(String(l.moduleId)) ?? []), l]);

  return {
    id: course._id,
    slug: course.slug,
    title: course.title,
    categories: course.categories,
    format: course.format,
    priceCents: course.priceCents,
    listPriceCents: course.listPriceCents ?? null,
    currency: course.currency,
    coverUrl: cover(course.coverAssetId),
    landing: course.landing ?? {},
    moduleCount: modules.length,
    lessonCount: lessons.filter((l) => l.kind !== 'quiz').length, // the module checks are not "lessons"
    durationSec: lessons.reduce((n, l) => n + l.durationSec, 0),
    modules: modules.map((m) => ({
      id: m._id,
      number: m.number || String(m.order).padStart(2, '0'),
      title: m.title,
      promise: m.promise ?? null,
      order: m.order,
      freePreview: m.freePreview,
      lessons: (byModule.get(String(m._id)) ?? []).map((l) => ({
        id: l._id,
        kind: l.kind,
        title: l.title,
        order: l.order,
        freePreview: l.freePreview,
        durationSec: l.durationSec,
      })),
    })),
  };
}

const publicBook = (b: IBook, cover: (id?: Types.ObjectId) => string | null) => ({
  id: b._id,
  slug: b.slug,
  title: b.title,
  description: b.description,
  chapters: b.chapters,
  exhibits: b.exhibits,
  priceCents: b.priceCents,
  currency: b.currency,
  coverUrl: cover(b.coverAssetId), // pdfAssetId is never exposed
});

export async function listBooks({ skip, limit }: Page) {
  const [books, total] = await Promise.all([
    Book.find({ status: 'published' }).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Book.countDocuments({ status: 'published' }),
  ]);
  const cover = await coverUrls(books.map((b) => b.coverAssetId));
  return { items: books.map((b) => publicBook(b, cover)), total };
}

export async function getBook(slug: string) {
  const book = await Book.findOne({ slug, status: 'published' });
  if (!book) throw createError('Book not found.', 404);
  return publicBook(book, await coverUrls([book.coverAssetId]));
}
