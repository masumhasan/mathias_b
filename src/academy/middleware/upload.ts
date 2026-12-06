import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import multer from 'multer';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { UPLOAD_DIR, UPLOAD_RULES, UploadKind } from '../config';
import { createError } from '../../middleware/errorHandler';

export const INCOMING_DIR = path.join(UPLOAD_DIR, 'incoming');

const MB = 1024 * 1024;

function build(kind: UploadKind): RequestHandler {
  const rule = UPLOAD_RULES[kind];
  const handler = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        fs.mkdir(INCOMING_DIR, { recursive: true })
          .then(() => cb(null, INCOMING_DIR))
          .catch((e: Error) => cb(e, ''));
      },
      filename: (_req, _file, cb) => cb(null, randomUUID()), // never the client's filename
    }),
    limits: { fileSize: rule.maxBytes, files: 1, fields: 5 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      if (!(rule.exts as readonly string[]).includes(ext)) {
        cb(createError(`Only ${rule.exts.join(', ')} files are allowed for ${kind} uploads.`, 415));
        return;
      }
      cb(null, true);
    },
  }).single('file');

  return (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res, (err: unknown) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        const tooBig = err.code === 'LIMIT_FILE_SIZE';
        return next(createError(tooBig ? `File too large (max ${rule.maxBytes / MB} MB).` : err.message, tooBig ? 413 : 400));
      }
      next(err);
    });
  };
}

/** One pre-built multer instance per upload kind (limits are static per instance). */
export const uploaders: Record<UploadKind, RequestHandler> = {
  video: build('video'),
  pdf: build('pdf'),
  image: build('image'),
  audio: build('audio'),
};
