import type { Readable } from 'stream';
import { LocalDiskStorage } from './localDisk';
import { UPLOAD_DIR } from '../config';

/**
 * Everything that touches media bytes goes through this interface, so moving
 * to S3/R2 later means writing one new driver and changing the line below.
 */
export interface StorageDriver {
  /** Take ownership of a temp file that has already been validated. */
  adopt(tempPath: string, key: string): Promise<void>;
  size(key: string): Promise<number>;
  read(key: string, range?: { start: number; end: number }): Readable;
  remove(key: string): Promise<void>;
}

export const storage: StorageDriver = new LocalDiskStorage(UPLOAD_DIR);
