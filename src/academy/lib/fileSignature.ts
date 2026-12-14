import fs from 'fs/promises';
import type { AssetKind } from '../models/MediaAsset';

/** Detect the real type from the file's first bytes. The client's mimetype header is never trusted. */
export async function sniffMime(filePath: string, kind: AssetKind): Promise<string | null> {
  const fh = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fh.read(buf, 0, 16, 0);
    return sniffMimeFromBytes(buf.subarray(0, bytesRead), kind);
  } finally {
    await fh.close();
  }
}

export function sniffMimeFromBytes(buf: Buffer, kind: AssetKind): string | null {
  if (buf.length < 12) return null;

  if (kind === 'pdf') return buf.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : null;

  if (kind === 'audio') {
    // MP3 starts with an ID3 tag or directly with an MPEG frame-sync (11 set bits).
    if (buf.subarray(0, 3).toString('latin1') === 'ID3') return 'audio/mpeg';
    return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 ? 'audio/mpeg' : null;
  }

  if (kind === 'video') {
    if (buf.subarray(4, 8).toString('latin1') === 'ftyp') return 'video/mp4';
    if (buf.readUInt32BE(0) === 0x1a45dfa3) return 'video/webm';
    return null;
  }

  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') {
    return 'image/webp';
  }
  return null; // SVG is deliberately unsupported: it can carry scripts
}
