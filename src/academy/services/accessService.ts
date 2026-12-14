import type { Types } from 'mongoose';
import { User } from '../../models/User';
import { Enrollment } from '../models/Enrollment';
import { Course } from '../models/Course';
import { Lesson } from '../models/Lesson';
import { Book } from '../models/Book';
import type { IMediaAsset } from '../models/MediaAsset';
import type { ItemKind } from '../models/Order';
import { ACCESS_CACHE_MS } from '../config';

type Id = Types.ObjectId | string;

export async function isAdmin(userId: Id): Promise<boolean> {
  return !!(await User.exists({ _id: userId, role: 'admin' }));
}

/** Active (not revoked) purchase or grant. Subscription tiers never count here. */
export async function hasEnrollment(userId: Id, kind: ItemKind, itemId: Id): Promise<boolean> {
  return !!(await Enrollment.exists({ userId, kind, itemId, revokedAt: null }));
}

/** Full course access: enrolled, or an admin previewing from the studio. */
export async function canAccessCourse(userId: Id, courseId: Id): Promise<boolean> {
  return (await hasEnrollment(userId, 'course', courseId)) || (await isAdmin(userId));
}

/** A free-preview lesson is open to any signed-in user, but only while its course is published. */
export async function canViewLesson(
  userId: Id,
  lesson: { courseId: Types.ObjectId; freePreview: boolean },
): Promise<boolean> {
  if (lesson.freePreview && (await Course.exists({ _id: lesson.courseId, status: 'published' }))) return true;
  return canAccessCourse(userId, lesson.courseId);
}

/**
 * Rules for the media route. Images are public (covers, instructor photos).
 * Video/PDF need a signed-in user who may view a lesson or book that uses the file.
 * An asset that nothing uses yet is visible to admins only.
 */
// shortcut: per-process memory, only grants are cached; with several API processes each keeps its own (still <= ACCESS_CACHE_MS stale).
const grants = new Map<string, number>();

export async function canAccessAsset(userId: Id | undefined, asset: IMediaAsset): Promise<boolean> {
  if (asset.kind === 'image') return true;
  if (!userId) return false;
  const key = `${String(userId)}:${String(asset._id)}`;
  if ((grants.get(key) ?? 0) > Date.now()) return true;
  const allowed = await checkAssetAccess(userId, asset);
  if (allowed && ACCESS_CACHE_MS > 0) {
    if (grants.size > 5000) grants.clear();
    grants.set(key, Date.now() + ACCESS_CACHE_MS);
  }
  return allowed;
}

async function checkAssetAccess(userId: Id, asset: IMediaAsset): Promise<boolean> {
  // One round of queries, not four in a row: every Range request of a video can land here.
  const [admin, lessons, books] = await Promise.all([
    isAdmin(userId),
    Lesson.find({ $or: [{ assetId: asset._id }, { audioAssetId: asset._id }, { 'downloads.assetId': asset._id }] }).select('courseId freePreview').lean(),
    Book.find({ pdfAssetId: asset._id }).select('_id').lean(),
  ]);
  if (admin) return true;
  for (const lesson of lessons) if (await canViewLesson(userId, lesson)) return true;
  for (const book of books) if (await hasEnrollment(userId, 'book', book._id)) return true;
  return false;
}
