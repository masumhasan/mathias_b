import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { asyncHandler, createError } from '../../middleware/errorHandler';
import { getBook, getCourseDetail, listBooks, listCourses } from '../services/catalogService';
import { canAccessAsset } from '../services/accessService';
import { resolveViewer, streamAsset } from '../services/mediaService';
import { MediaAsset } from '../models/MediaAsset';
import { oid, parsePage } from '../lib/http';

const router = Router();

const CourseQuery = z.object({
  category: z.string().trim().max(50).optional(),
  q: z.string().trim().max(100).optional(),
});

router.get(
  '/courses',
  asyncHandler(async (req: Request, res: Response) => {
    const filter = CourseQuery.parse(req.query);
    res.json(await listCourses(filter, parsePage(req.query)));
  }),
);

router.get(
  '/courses/:slug',
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ course: await getCourseDetail(req.params.slug.toLowerCase()) });
  }),
);

router.get(
  '/books',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await listBooks(parsePage(req.query)));
  }),
);

router.get(
  '/books/:slug',
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ book: await getBook(req.params.slug.toLowerCase()) });
  }),
);

/**
 * GET /api/academy/media/:assetId
 * Images are public. Video/PDF need a Bearer token or the signed `?t=` URL
 * issued with a lesson, and the viewer must be allowed to see that lesson/book.
 */
router.get(
  '/media/:assetId',
  asyncHandler(async (req: Request, res: Response) => {
    const asset = await MediaAsset.findById(oid(req.params.assetId, 'File'));
    if (!asset || asset.status === 'uploaded') throw createError('File not found.', 404);

    const viewerId = asset.kind === 'image' ? undefined : await resolveViewer(req, asset);
    if (!(await canAccessAsset(viewerId, asset))) throw createError('You do not have access to this file.', 403);

    await streamAsset(req, res, asset, { download: req.query.download === '1' });
  }),
);

export default router;
