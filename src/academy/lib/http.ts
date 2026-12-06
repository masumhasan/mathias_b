import mongoose, { Types } from 'mongoose';
import { createError } from '../../middleware/errorHandler';

/** Parse a path/body id; an invalid id is a 404, never a 500 CastError. */
export function oid(id: unknown, what = 'Resource'): Types.ObjectId {
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) throw createError(`${what} not found.`, 404);
  return new Types.ObjectId(id);
}

export interface Page {
  page: number;
  limit: number;
  skip: number;
}

export function parsePage(query: Record<string, unknown>, maxLimit = 100): Page {
  const page = Math.max(1, parseInt(String(query.page ?? '1'), 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(String(query.limit ?? '20'), 10) || 20));
  return { page, limit, skip: (page - 1) * limit };
}

/** Run a write; turn a unique-index violation into a clean 409. */
export async function orConflict<T>(op: Promise<T>, message: string): Promise<T> {
  try {
    return await op;
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw createError(message, 409, 'DUPLICATE');
    throw err;
  }
}

/** Mongo update document; omits $unset when empty (older servers reject an empty operator). */
export const buildUpdate = (set: Record<string, unknown>, unset: Record<string, 1>) =>
  Object.keys(unset).length ? { $set: set, $unset: unset } : { $set: set };

/** Escape user text before it goes into a $regex. */
export const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}
