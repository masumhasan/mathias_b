import { NextFunction, Request, Response, Router } from 'express';
import { asyncHandler, createError } from '../../middleware/errorHandler';
import { uploaders } from '../middleware/upload';
import { UPLOAD_RULES, UploadKind } from '../config';
import { ListQuery } from '../schemas';
import { assetDto, deleteAsset, listAssets, registerUpload } from '../services/admin/uploadAdmin';
import { oid, parsePage } from '../lib/http';
import { Types } from 'mongoose';

/** Studio: media library. Multipart only (the JSON body limit is 100 KB). */
const router = Router();
const adminId = (req: Request): string => req.userId as string;

/** POST /uploads/:kind (video | pdf | image), multipart field "file". */
router.post(
  '/uploads/:kind',
  (req: Request, res: Response, next: NextFunction) => {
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
