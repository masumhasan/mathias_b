import { pipeline } from 'stream';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { User } from '../../models/User';
import { verifyAuthToken } from '../../services/authService';
import { createError } from '../../middleware/errorHandler';
import type { IMediaAsset } from '../models/MediaAsset';
import { MEDIA_TOKEN_TTL } from '../config';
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

async function assertNotBanned(userId: string): Promise<void> {
  if (!(await User.exists({ _id: userId, banned: { $ne: true } }))) throw createError('Invalid session.', 401);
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
  let size: number;
  try {
    size = await storage.size(asset.storageKey);
  } catch {
    throw createError('File is missing from storage.', 404);
  }

  const range = parseRange(req.headers.range, size);
  if (range === 'invalid') {
    res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
    return;
  }

  const filename = encodeURIComponent(asset.originalName);
  res.setHeader('Content-Type', asset.mime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', `${opts.download ? 'attachment' : 'inline'}; filename*=UTF-8''${filename}`);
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
    pipeline(storage.read(asset.storageKey, range ?? undefined), res, () => resolve());
  });
}
