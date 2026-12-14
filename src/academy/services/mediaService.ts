import { pipeline, type Readable } from 'stream';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { User } from '../../models/User';
import { verifyAuthToken } from '../../services/authService';
import { createError } from '../../middleware/errorHandler';
import type { IMediaAsset } from '../models/MediaAsset';
import { MediaAsset } from '../models/MediaAsset';
import type { Types } from 'mongoose';
import { ACCESS_CACHE_MS, MEDIA_TOKEN_TTL } from '../config';
import { parseRange } from '../lib/range';
import { storage } from '../storage';

const AUDIENCE = 'academy-media';

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not defined in environment');
  return s;
}

export const mediaPath = (assetId: unknown): string => `/api/academy/media/${String(assetId)}`;

/**
 * Browsers cannot send an Authorization header from <video src>, so lesson
 * responses carry a short-lived URL token bound to one user and one asset.
 * Access is re-checked on every stream, so a refund still cuts access at once.
 */
export function signedMediaUrl(userId: unknown, assetId: unknown): string {
  const t = jwt.sign({ sub: String(userId), aid: String(assetId) }, secret(), {
    audience: AUDIENCE,
    expiresIn: MEDIA_TOKEN_TTL,
  });
  return `${mediaPath(assetId)}?t=${t}`;
}

// shortcut: per-process memory like the access grants in accessService; a ban bites within ACCESS_CACHE_MS. Needed because a video is fetched in many Range requests.
const notBanned = new Map<string, number>();

async function assertNotBanned(userId: string): Promise<void> {
  if ((notBanned.get(userId) ?? 0) > Date.now()) return;
  if (!(await User.exists({ _id: userId, banned: { $ne: true } }))) throw createError('Invalid session.', 401);
  if (ACCESS_CACHE_MS > 0) {
    if (notBanned.size > 5000) notBanned.clear();
    notBanned.set(userId, Date.now() + ACCESS_CACHE_MS);
  }
}

/** Who is asking? A media token for this exact asset, or a normal Bearer token. */
export async function resolveViewer(req: Request, asset: IMediaAsset): Promise<string> {
  const t = typeof req.query.t === 'string' ? req.query.t : undefined;
  try {
    if (t) {
      const p = jwt.verify(t, secret(), { audience: AUDIENCE }) as { sub: string; aid: string };
      if (p.aid !== String(asset._id)) throw new Error('asset mismatch');
      await assertNotBanned(p.sub);
      return p.sub;
    }
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new Error('no credentials');
    const { userId } = verifyAuthToken(header.slice(7));
    await assertNotBanned(userId);
    return userId;
  } catch {
    throw createError('Authentication required.', 401);
  }
}

/** Stream a stored file with HTTP Range support so video can seek. */
export async function streamAsset(
  req: Request,
  res: Response,
  asset: IMediaAsset,
  opts: { download?: boolean } = {},
): Promise<void> {
  const size = asset.size; // recorded at upload; saves a round trip to R2 on every Range request
  const range = parseRange(req.headers.range, size);
  if (range === 'invalid') {
    res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
    return;
  }

  const filename = encodeURIComponent(asset.originalName);
  const disposition = `${opts.download ? 'attachment' : 'inline'}; filename*=UTF-8''${filename}`;
  if (process.env.VERCEL && asset.kind !== 'image') {
    try {
      await storage.size(asset.storageKey);
    } catch (err) {
      if (!['NotFound', 'NoSuchKey'].includes((err as Error).name)) throw err;
      throw createError('File is missing from storage.', 404);
    }
    const url = await storage.presignRead(asset.storageKey, asset.mime, disposition);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.redirect(307, url);
    return;
  }

  // Open the object before sending any header, so a missing file is still a clean 404.
  let body: Readable;
  try {
    body = await storage.read(asset.storageKey, range ?? undefined);
  } catch (err) {
    if (!['NotFound', 'NoSuchKey'].includes((err as Error).name)) throw err; // credentials / network problems must not look like a missing file
    throw createError('File is missing from storage.', 404);
  }

  res.setHeader('Content-Type', asset.mime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', disposition);
  res.setHeader('Cache-Control', asset.kind === 'image' ? 'public, max-age=3600' : 'private, no-store');
  // helmet defaults to same-origin; the site is on another origin and embeds this directly.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  if (range) {
    res.status(206);
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    res.setHeader('Content-Length', range.end - range.start + 1);
  } else {
    res.setHeader('Content-Length', size);
  }

  await new Promise<void>((resolve) => {
    // A client that seeks or closes the tab aborts the stream; that is normal, not an error.
    pipeline(body, res, () => resolve());
  });
}

/**
 * Images are public, so when R2_PUBLIC_URL is set (a public domain on the bucket) they are served by Cloudflare
 * directly instead of through this API. Videos, PDFs and audio always go through the access-checked route.
 */
const R2_PUBLIC_URL = process.env.R2_PUBLIC_URL?.replace(/\/+$/, '');

export const imageUrl = (a: Pick<IMediaAsset, '_id' | 'storageKey'>): string =>
  R2_PUBLIC_URL ? `${R2_PUBLIC_URL}/${a.storageKey}` : mediaPath(a._id);

/** For records that only hold a cover's asset id: one batched lookup, then a sync id -> url function. */
export async function coverUrls(ids: (Types.ObjectId | undefined)[]): Promise<(id?: Types.ObjectId) => string | null> {
  if (!R2_PUBLIC_URL) return (id) => (id ? mediaPath(id) : null);
  const found = await MediaAsset.find({ _id: { $in: ids.filter(Boolean) }, status: { $ne: 'uploaded' } }).select('storageKey').lean();
  const byId = new Map(found.map((a) => [String(a._id), a]));
  return (id) => {
    if (!id) return null;
    const a = byId.get(String(id));
    return a ? imageUrl(a) : mediaPath(id);
  };
}
