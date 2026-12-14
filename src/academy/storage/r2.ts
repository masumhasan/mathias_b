import fs from 'fs';
import fsp from 'fs/promises';
import type { Readable } from 'stream';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { StorageDriver } from './index';

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not defined in environment (Cloudflare R2 storage)`);
  return v;
}

/** Cloudflare R2 through its S3-compatible API. Credentials come from the R2_* environment variables. */
export class R2Storage implements StorageDriver {
  private readonly bucket = need('R2_BUCKET_NAME');
  private readonly client = new S3Client({
    region: 'auto',
    endpoint: need('R2_ENDPOINT'),
    credentials: { accessKeyId: need('R2_ACCESS_KEY_ID'), secretAccessKey: need('R2_SECRET_ACCESS_KEY') },
    // Newer SDK versions add checksum headers by default; R2 only wants them when an operation requires them.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });

  /** Multipart upload streamed from disk, so a 2 GB video never sits in memory. */
  async adopt(tempPath: string, key: string, mime?: string): Promise<void> {
    try {
      await new Upload({
        client: this.client,
        params: { Bucket: this.bucket, Key: key, Body: fs.createReadStream(tempPath), ContentType: mime },
        partSize: 16 * 1024 * 1024, // 2 GB = 128 parts, far below the 10,000-part limit
        queueSize: 4,
      }).done();
    } finally {
      await fsp.rm(tempPath, { force: true });
    }
  }

  async presignUpload(key: string, mime: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: mime }),
      { expiresIn: 900 },
    );
  }

  async presignRead(key: string, mime: string, disposition: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: mime,
        ResponseContentDisposition: disposition,
        ResponseCacheControl: 'private, no-store',
      }),
      { expiresIn: 300 },
    );
  }

  async size(key: string): Promise<number> {
    const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
    return head.ContentLength ?? 0;
  }

  async read(key: string, range?: { start: number; end: number }): Promise<Readable> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: range ? `bytes=${range.start}-${range.end}` : undefined }),
    );
    return res.Body as Readable;
  }

  async remove(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key })); // R2 returns success for a missing key
  }
}
