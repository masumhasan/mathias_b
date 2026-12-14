/**
 * One-off: moves media that was stored on local disk (<uploads>/files/<storageKey>) into Cloudflare R2
 * under the new folder layout (academy/<kind>s/<yyyy>/<mm>/<uuid><ext>) and updates each asset's storageKey.
 *
 *   npm run migrate:r2            # dry run: lists what would move, changes nothing
 *   npm run migrate:r2 -- --yes   # uploads to R2 and updates MongoDB
 *
 * Targets the database in MONGODB_URL and the bucket in R2_*. Local files are copied, never deleted;
 * remove <uploads>/files yourself once the site plays everything from R2. Safe to re-run: assets whose
 * key already starts with "academy/" are skipped.
 */
import 'dotenv/config';
import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { MediaAsset } from '../src/academy/models/MediaAsset';
import { storage } from '../src/academy/storage';
import { mediaKey } from '../src/academy/storage/key';
import { UPLOAD_DIR } from '../src/academy/config';
import { INCOMING_DIR } from '../src/academy/middleware/upload';

async function main(): Promise<void> {
  const apply = process.argv.includes('--yes');
  await connectDatabase();
  const assets = await MediaAsset.find({ storageKey: { $not: /^academy\// } });
  console.log(`${apply ? 'MIGRATING' : 'DRY RUN'}: ${assets.length} asset(s) still on the old layout`); // eslint-disable-line no-console

  let moved = 0;
  for (const a of assets) {
    const local = path.join(UPLOAD_DIR, 'files', a.storageKey);
    if (!(await fs.stat(local).then(() => true, () => false))) {
      console.log(`  MISSING locally, skipped: ${a.storageKey}`); // eslint-disable-line no-console
      continue;
    }
    const key = mediaKey(a.kind, randomUUID(), path.extname(a.storageKey), a.createdAt);
    console.log(`  ${a.storageKey}  ->  ${key}`); // eslint-disable-line no-console
    if (!apply) continue;

    await fs.mkdir(INCOMING_DIR, { recursive: true });
    const tmp = path.join(INCOMING_DIR, `migrate-${randomUUID()}`);
    await fs.copyFile(local, tmp); // adopt() deletes its input; keep the original
    await storage.adopt(tmp, key, a.mime);
    a.storageKey = key;
    await a.save();
    moved++;
  }
  console.log(apply ? `Done: ${moved} moved.` : 'Nothing changed. Re-run with --yes to migrate.'); // eslint-disable-line no-console
  await disconnectDatabase();
}

main().catch((err) => {
  console.error(err); // eslint-disable-line no-console
  process.exit(1);
});
