import fsp from 'fs/promises';
import { Readable } from 'stream';
import type { StorageDriver } from './index';

/** Tests and `npm run dev:local` only: keeps objects in RAM so nothing ever reaches the real bucket. */
export class MemoryStorage implements StorageDriver {
  private readonly objects = new Map<string, Buffer>();

  private lookup(key: string): Promise<Buffer> {
    const buf = this.objects.get(key);
    return buf ? Promise.resolve(buf) : Promise.reject(Object.assign(new Error('NotFound'), { name: 'NotFound' }));
  }

  async adopt(tempPath: string, key: string): Promise<void> {
    try {
      this.objects.set(key, await fsp.readFile(tempPath));
    } finally {
      await fsp.rm(tempPath, { force: true });
    }
  }

  size(key: string): Promise<number> {
    return this.lookup(key).then((b) => b.length);
  }

  read(key: string, range?: { start: number; end: number }): Promise<Readable> {
    return this.lookup(key).then((buf) => Readable.from([range ? buf.subarray(range.start, range.end + 1) : buf]));
  }

  remove(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }
}
