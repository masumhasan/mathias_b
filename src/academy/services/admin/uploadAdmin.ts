import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import type { Types } from 'mongoose';
import { MediaAsset, IMediaAsset, AssetKind } from '../../models/MediaAsset';
import { imageUrl, signedMediaUrl } from '../mediaService';
import { Lesson } from '../../models/Lesson';
import { Course } from '../../models/Course';
import { Book } from '../../models/Book';
import { storage } from '../../storage';
import { mediaKey } from '../../storage/key';
import { sniffMime, sniffMimeFromBytes } from '../../lib/fileSignature';
import { UPLOAD_RULES, UploadKind } from '../../config';
import { createError } from '../../../middleware/errorHandler';
import { Page, oid } from '../../lib/http';
import type { Readable } from 'stream';

const MIME_BY_EXTENSION: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
};

/** Issue a short-lived URL so large media uploads bypass the serverless request body. */
export async function beginDirectUpload(
  kind: UploadKind,
  originalName: string,
  size: number,
  ownerId: Types.ObjectId,
): Promise<{ id: string; url: string; mime: string }> {
  if (!Number.isSafeInteger(size) || size <= 0 || size > UPLOAD_RULES[kind].maxBytes) {
    throw createError(`File size is invalid or exceeds the ${UPLOAD_RULES[kind].maxBytes / (1024 * 1024)} MB limit.`, 413);
  }

  const safeName = originalName.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';
  const ext = path.extname(safeName).toLowerCase();
  if (!safeName || safeName.length > 255) throw createError('File name is invalid.', 400);
  if (!(UPLOAD_RULES[kind].exts as readonly string[]).includes(ext)) {
    throw createError(`Only ${UPLOAD_RULES[kind].exts.join(', ')} files are allowed for ${kind}.`, 415);
  }

  const key = mediaKey(kind, randomUUID(), ext);
  const asset = await MediaAsset.create({
    storageKey: key,
    originalName: safeName,
    mime: 'application/octet-stream',
    size,
    kind,
    status: 'uploaded',
    ownerId,
  });

  try {
    const mime = MIME_BY_EXTENSION[ext];
    return { id: String(asset._id), url: await storage.presignUpload(key, mime), mime };
  } catch (err) {
    await asset.deleteOne();
    throw err;
  }
}

/** Verify the uploaded object and mark it ready before it can be attached to a course. */
export async function completeDirectUpload(id: string, ownerId: Types.ObjectId): Promise<IMediaAsset> {
  const asset = await MediaAsset.findOne({ _id: id, ownerId });
  if (!asset) throw createError('Upload not found.', 404);
  if (asset.status !== 'uploaded') return asset;

  let actualSize: number;
  try {
    actualSize = await storage.size(asset.storageKey);
  } catch (err) {
    if (['NotFound', 'NoSuchKey'].includes((err as Error).name)) {
      throw createError('The upload is not present in storage yet.', 409, 'UPLOAD_NOT_FOUND');
    }
    throw err;
  }
  if (actualSize !== asset.size) {
    await storage.remove(asset.storageKey);
    await asset.deleteOne();
    throw createError('Uploaded file size does not match the declared size.', 400, 'UPLOAD_SIZE_MISMATCH');
  }

  const bytes = await readBytes(await storage.read(asset.storageKey, { start: 0, end: 15 }), 16);
  const mime = sniffMimeFromBytes(bytes, asset.kind);
  if (!mime || mime !== MIME_BY_EXTENSION[path.extname(asset.originalName).toLowerCase()]) {
    await storage.remove(asset.storageKey);
    await asset.deleteOne();
    const hint = asset.kind === 'audio'
      ? ' It may be an M4A/WAV/other format that was only renamed to .mp3; export it as a real MP3.'
      : '';
    throw createError(`File content does not look like a valid ${asset.kind}.${hint}`, 415);
  }

  asset.mime = mime;
  asset.status = 'ready';
  await asset.save();
  return asset;
}

async function readBytes(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const take = Math.min(bytes.length, maxBytes - length);
    if (take <= 0) break;
    chunks.push(bytes.subarray(0, take));
    length += take;
  }
  return Buffer.concat(chunks, length);
}

/** Idempotently remove an unfinished upload after cancellation or a failed transfer. */
export async function cancelDirectUpload(id: string, ownerId: Types.ObjectId): Promise<void> {
  const asset = await MediaAsset.findOne({ _id: id, ownerId, status: 'uploaded' });
  if (!asset) return;
  await storage.remove(asset.storageKey);
  await asset.deleteOne();
}

/** Validate a freshly uploaded temp file by its real bytes, then upload it to storage (Cloudflare R2). */
export async function registerUpload(
  kind: UploadKind,
  file: Express.Multer.File | undefined,
  ownerId: Types.ObjectId,
): Promise<IMediaAsset> {
  if (!file) throw createError('No file received. Send multipart field "file".', 400);

  const mime = await sniffMime(file.path, kind).catch(() => null);
  if (!mime) {
    await fs.rm(file.path, { force: true });
    const hint = kind === 'audio' ? ' It may be an M4A/WAV/other format that was only renamed to .mp3; export it as a real MP3.' : '';
    throw createError(`File content does not look like a valid ${kind}.${hint}`, 415);
  }

  const ext = path.extname(file.originalname).toLowerCase();
  const key = mediaKey(kind, randomUUID(), ext);
  const asset = await MediaAsset.create({
    storageKey: key,
    originalName: path.basename(file.originalname).slice(0, 255),
    mime,
    size: file.size,
    kind,
    status: 'uploaded',
    ownerId,
  }).catch(async (err: unknown) => {
    await fs.rm(file.path, { force: true }); // do not orphan the temp file if the record cannot be saved
    throw err;
  });

  try {
    await storage.adopt(file.path, key, mime); // uploads to R2 and deletes the temp file
  } catch (err) {
    await Promise.all([asset.deleteOne(), fs.rm(file.path, { force: true })]);
    throw err;
  }
  asset.status = 'ready';
  await asset.save();
  return asset;
}

export async function listAssets(kind: UploadKind | undefined, { skip, limit }: Page) {
  const filter = { status: { $ne: 'uploaded' }, ...(kind ? { kind } : {}) };
  const [items, total] = await Promise.all([
    MediaAsset.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    MediaAsset.countDocuments(filter),
  ]);
  return { items, total };
}

/** An id coming from the studio must point at a finished upload of an allowed kind. */
export async function assertAsset(id: string, kinds: AssetKind[]): Promise<Types.ObjectId> {
  const asset = await MediaAsset.findById(oid(id, 'Asset')).select('kind status').lean();
  if (!asset || asset.status === 'uploaded') throw createError('Asset not found.', 404);
  if (!kinds.includes(asset.kind)) throw createError(`Asset must be: ${kinds.join(' or ')}.`, 400);
  return asset._id;
}

/** Studio view of an asset. Video/PDF get a signed preview URL because <video> cannot send a Bearer header. */
export function assetDto(a: IMediaAsset, adminId: string) {
  return {
    id: a._id,
    kind: a.kind,
    originalName: a.originalName,
    mime: a.mime,
    size: a.size,
    status: a.status,
    createdAt: a.createdAt,
    previewUrl: a.kind === 'image' ? imageUrl(a) : signedMediaUrl(adminId, a._id),
  };
}

/** Flip assets to 'published' once a lesson, cover or book points at them. */
export async function markPublished(ids: (Types.ObjectId | undefined)[]): Promise<void> {
  const real = ids.filter((id): id is Types.ObjectId => !!id);
  if (real.length) await MediaAsset.updateMany({ _id: { $in: real } }, { status: 'published' });
}

export async function deleteAsset(id: Types.ObjectId): Promise<void> {
  const asset = await MediaAsset.findById(id);
  if (!asset) throw createError('Asset not found.', 404);

  const [lesson, course, book] = await Promise.all([
    Lesson.exists({ $or: [{ assetId: id }, { audioAssetId: id }, { 'downloads.assetId': id }] }),
    Course.exists({ coverAssetId: id }),
    Book.exists({ $or: [{ coverAssetId: id }, { pdfAssetId: id }] }),
  ]);
  if (lesson || course || book) throw createError('Asset is in use. Detach it first.', 409, 'ASSET_IN_USE');

  await storage.remove(asset.storageKey);
  await asset.deleteOne();
}
