import { NextFunction, Request, Response, Router } from 'express';
import { asyncHandler, createError } from '../../middleware/errorHandler';
import { uploaders } from '../middleware/upload';
import { UPLOAD_RULES, UploadKind } from '../config';
import { ListQuery } from '../schemas';
import {
  assetDto,
  beginDirectUpload,
  cancelDirectUpload,
  completeDirectUpload,
  deleteAsset,
  listAssets,
  registerUpload,
} from '../services/admin/uploadAdmin';
import { oid, parsePage } from '../lib/http';
import { Types } from 'mongoose';
import { z } from 'zod';

/** Studio: media library and direct-to-storage upload endpoints. */
const router = Router();
const adminId = (req: Request): string => req.userId as string;

/** POST /uploads/:kind/direct: get an R2 URL for a browser-to-storage upload. */
router.post(
  '/uploads/:kind/direct',
  asyncHandler(async (req: Request, res: Response) => {
    const kind = req.params.kind;
    if (!Object.prototype.hasOwnProperty.call(UPLOAD_RULES, kind)) throw createError('Unknown upload kind.', 404);
    const input = z.object({
      originalName: z.string().trim().min(1).max(255),
      size: z.number().int().positive(),
    }).parse(req.body);
    const upload = await beginDirectUpload(kind as UploadKind, input.originalName, input.size, new Types.ObjectId(adminId(req)));
    res.status(201).json(upload);
  }),
);

/** POST /uploads/:id/direct/complete: verify the R2 object before registering it as ready. */
router.post(
  '/uploads/:id/direct/complete',
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(oid(req.params.id, 'Upload'));
    const asset = await completeDirectUpload(id, new Types.ObjectId(adminId(req)));
    res.status(200).json({ asset: assetDto(asset, adminId(req)) });
  }),
);

/** DELETE /uploads/:id/direct: clean up a cancelled or failed transfer. */
router.delete(
  '/uploads/:id/direct',
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(oid(req.params.id, 'Upload'));
    await cancelDirectUpload(id, new Types.ObjectId(adminId(req)));
    res.status(204).send();
  }),
);

/** POST /uploads/:kind (video | pdf | image), multipart field "file". */
router.post(
  '/uploads/:kind',
  (req: Request, res: Response, next: NextFunction) => {
    if (process.env.VERCEL) return next(createError('Use the direct-to-storage upload endpoint on Vercel.', 410));
    const kind = req.params.kind;
    // hasOwnProperty, not `in`: "constructor" or "__proto__" must not pass as an upload kind.
    if (!Object.prototype.hasOwnProperty.call(UPLOAD_RULES, kind)) return next(createError('Unknown upload kind.', 404));
    uploaders[kind as UploadKind](req, res, next);
  },
  asyncHandler(async (req: Request, res: Response) => {
    const asset = await registerUpload(req.params.kind as UploadKind, req.file, new Types.ObjectId(adminId(req)));
    res.status(201).json({ asset: assetDto(asset, adminId(req)) });
  }),
);

router.get(
  '/uploads',
  asyncHandler(async (req: Request, res: Response) => {
    const { kind } = ListQuery.parse(req.query);
    const { items, total } = await listAssets(kind, parsePage(req.query));
    res.json({ total, items: items.map((a) => assetDto(a as never, adminId(req))) });
  }),
);

router.delete(
  '/uploads/:id',
  asyncHandler(async (req: Request, res: Response) => {
    await deleteAsset(oid(req.params.id, 'Asset'));
    res.json({ deleted: true });
  }),
);

export default router;
