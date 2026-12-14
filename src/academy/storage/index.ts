import type { Readable } from 'stream';
import { R2Storage } from './r2';
import { MemoryStorage } from './memory';

/**
 * Everything that touches media bytes goes through this interface.
 * Production storage is Cloudflare R2; there is no local-disk driver.
 */
export interface StorageDriver {
  /** Upload a validated temp file under `key`, then delete the temp file (also when the upload fails). */
  adopt(tempPath: string, key: string, mime?: string): Promise<void>;
  /** Create a short-lived URL for a browser to upload directly to object storage. */
  presignUpload(key: string, mime: string): Promise<string>;
  /** Create a short-lived URL for a browser to fetch a protected object directly from storage. */
  presignRead(key: string, mime: string, disposition: string): Promise<string>;
  /** Rejects with an error named "NotFound" when the object does not exist. */
  size(key: string): Promise<number>;
  read(key: string, range?: { start: number; end: number }): Promise<Readable>;
  remove(key: string): Promise<void>;
}

// STORAGE_DRIVER=memory is for the automated tests and `npm run dev:local` only (nothing persists).
export const storage: StorageDriver = process.env.STORAGE_DRIVER === 'memory' ? new MemoryStorage() : new R2Storage();
