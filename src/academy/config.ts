import path from 'path';

const MB = 1024 * 1024;

/** Staging only: an upload waits here for validation, then goes to Cloudflare R2 and the temp file is deleted. */
export const UPLOAD_DIR = process.env.ACADEMY_UPLOAD_DIR
  ? path.resolve(process.env.ACADEMY_UPLOAD_DIR)
  : path.resolve(__dirname, '..', '..', 'uploads');

export const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:3000';

/** How long a granted media permission is trusted (a video is fetched in many Range requests). Revocation lags by at most this. */
export const ACCESS_CACHE_MS = Number(process.env.ACADEMY_ACCESS_CACHE_MS ?? 15_000);

/** Bump when the terms / withdrawal wording changes; stored on each order as proof of what the buyer accepted. */
export const TERMS_VERSION = '2026-12';

export const MEDIA_TOKEN_TTL = '4h'; // long enough for one sitting of video

/** Per-kind upload rules: allowed extensions and size cap. Mime is verified by file signature. */
export const UPLOAD_RULES = {
  video: { maxBytes: 2048 * MB, exts: ['.mp4', '.webm'] },
  pdf: { maxBytes: 50 * MB, exts: ['.pdf'] },
  image: { maxBytes: 5 * MB, exts: ['.png', '.jpg', '.jpeg', '.webp'] },
  audio: { maxBytes: 200 * MB, exts: ['.mp3'] },
} as const;

export type UploadKind = keyof typeof UPLOAD_RULES;
