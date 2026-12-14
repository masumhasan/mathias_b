import type { Types } from 'mongoose';
import type { z } from 'zod';
import { Book, IBook } from '../../models/Book';
import { Enrollment } from '../../models/Enrollment';
import { Order } from '../../models/Order';
import type { BookCreateSchema, BookUpdateSchema } from '../../schemas';
import { assertAsset, markPublished } from './uploadAdmin';
import { createError } from '../../../middleware/errorHandler';
import { buildUpdate, orConflict, Page, slugify } from '../../lib/http';

const MIN_PRICE_CENTS = 50; // 0 means free; 1-49 cents could never be bought

export async function createBook(input: z.infer<typeof BookCreateSchema>): Promise<IBook> {
  const slug = input.slug ?? slugify(input.title);
  if (!slug) throw createError('Could not build a slug from that title. Provide one.', 400);
  const [cover, pdf] = await Promise.all([
    input.coverAssetId ? assertAsset(input.coverAssetId, ['image']) : undefined,
    input.pdfAssetId ? assertAsset(input.pdfAssetId, ['pdf']) : undefined,
  ]);
  const book = await orConflict(
    Book.create({ ...input, slug, coverAssetId: cover, pdfAssetId: pdf }),
    'A book with this slug already exists.',
  );
  await markPublished([cover, pdf]);
  return book;
}

export async function updateBook(id: Types.ObjectId, input: z.infer<typeof BookUpdateSchema>): Promise<IBook> {
  const book = await Book.findById(id);
  if (!book) throw createError('Book not found.', 404);

  const { coverAssetId, pdfAssetId, ...plain } = input;
  const set: Record<string, unknown> = { ...plain };
  const unset: Record<string, 1> = {};
  if (coverAssetId === null) unset.coverAssetId = 1;
  else if (coverAssetId) set.coverAssetId = await assertAsset(coverAssetId, ['image']);
  if (pdfAssetId === null) unset.pdfAssetId = 1;
  else if (pdfAssetId) set.pdfAssetId = await assertAsset(pdfAssetId, ['pdf']);

  if ((input.status ?? book.status) === 'published') {
    const willHavePdf = pdfAssetId === null ? false : !!(pdfAssetId ?? book.pdfAssetId);
    if (!willHavePdf) throw createError('Attach the PDF before publishing: buyers would get nothing.', 422, 'NOT_PUBLISHABLE');
    const price = input.priceCents ?? book.priceCents;
    if (price !== 0 && price < MIN_PRICE_CENTS) {
      throw createError('Set the price to 0 (free) or at least 0.50 before publishing.', 422, 'NOT_PUBLISHABLE');
    }
  }

  const saved = await orConflict(Book.findByIdAndUpdate(id, buildUpdate(set, unset), { new: true }), 'A book with this slug already exists.');
  await markPublished([saved?.coverAssetId, saved?.pdfAssetId]);
  return saved as IBook;
}

export async function listBooksAdmin({ skip, limit }: Page) {
  const [items, total] = await Promise.all([
    Book.find().sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Book.countDocuments(),
  ]);
  return { items, total };
}

export async function getBookAdmin(id: Types.ObjectId) {
  const book = await Book.findById(id).lean();
  if (!book) throw createError('Book not found.', 404);
  return book;
}

export async function deleteBook(id: Types.ObjectId): Promise<void> {
  if (!(await Book.exists({ _id: id }))) throw createError('Book not found.', 404);
  const [enrolled, ordered] = await Promise.all([Enrollment.exists({ kind: 'book', itemId: id }), Order.exists({ 'items.itemId': id })]);
  if (enrolled || ordered) throw createError('This book has buyers. Unpublish it instead of deleting.', 409, 'HAS_STUDENTS');
  await Book.deleteOne({ _id: id });
}
