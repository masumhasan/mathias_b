import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { parseRange } from '../../src/academy/lib/range';
import { sniffMime, sniffMimeFromBytes } from '../../src/academy/lib/fileSignature';
import { slugify } from '../../src/academy/lib/http';
import { mediaKey } from '../../src/academy/storage/key';

test('parseRange: open, closed, suffix and clamped ranges', () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=50-5000', 100), { start: 50, end: 99 });
});

test('parseRange: unsatisfiable or malformed ranges are invalid', () => {
  assert.equal(parseRange('bytes=100-', 100), 'invalid');
  assert.equal(parseRange('bytes=20-10', 100), 'invalid');
  assert.equal(parseRange('bytes=-0', 100), 'invalid');
  assert.equal(parseRange('items=0-1', 100), 'invalid');
});

test('sniffMime trusts bytes, not names', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sniff-'));
  const write = async (name: string, bytes: Buffer) => {
    const p = path.join(dir, name);
    await fs.writeFile(p, Buffer.concat([bytes, Buffer.alloc(16)]));
    return p;
  };
  const pdf = await write('a.pdf', Buffer.from('%PDF-1.7\n'));
  const mp4 = await write('a.mp4', Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom')]));
  const html = await write('evil.pdf', Buffer.from('<script>alert(1)</script>'));
  const png = await write('a.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  assert.equal(await sniffMime(pdf, 'pdf'), 'application/pdf');
  assert.equal(await sniffMime(mp4, 'video'), 'video/mp4');
  assert.equal(await sniffMime(png, 'image'), 'image/png');
  assert.equal(await sniffMime(html, 'pdf'), null);
  assert.equal(await sniffMime(pdf, 'video'), null);
  assert.equal(sniffMimeFromBytes(Buffer.from('%PDF-1.7\nxxxxxxxx'), 'pdf'), 'application/pdf');
  assert.equal(sniffMimeFromBytes(Buffer.from('<html>xxxxxxxx'), 'pdf'), null);
  await fs.rm(dir, { recursive: true, force: true });
});

test('mediaKey: bucket folders are academy/<kind>s/<yyyy>/<mm>/', () => {
  assert.equal(mediaKey('video', 'abc', '.mp4', new Date('2026-12-05T10:00:00Z')), 'academy/videos/2026/12/abc.mp4');
  assert.equal(mediaKey('pdf', 'abc', '.pdf', new Date('2027-01-31T23:00:00Z')), 'academy/pdfs/2027/01/abc.pdf');
});

test('slugify strips accents and punctuation', () => {
  assert.equal(slugify('Ausländerbehörde: Visa 101!'), 'auslanderbehorde-visa-101');
});
