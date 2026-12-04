import type { AppContext } from '../context';
import { gcFile } from './files';

export interface HousekeepingReport {
  orphanFiles: number;
  strayObjects: number;
  staleUploads: number;
  oldQuestions: number;
}

/**
 * Hourly: delete stored files nothing references, clean up uploads that failed or stalled more than
 * 24 hours ago, and clear visitor questions older than each workspace's retention (90 days by default).
 */
export async function runHousekeeping(ctx: AppContext): Promise<HousekeepingReport> {
  const { sql, store, log } = ctx;
  const report: HousekeepingReport = { orphanFiles: 0, strayObjects: 0, staleUploads: 0, oldQuestions: 0 };

  // 1. File rows that no document points at (library files are kept).
  const orphans = await sql<{ id: string }[]>`
    SELECT f.id FROM files f
    WHERE f.workspace_id IS NOT NULL AND f.created_at < now() - interval '10 minutes'
      AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.file_id = f.id)`;
  for (const o of orphans) if (await gcFile(sql, store, o.id)) report.orphanFiles++;

  // 2. Objects in storage that no file row knows about (e.g. a crash between upload and insert).
  const known = new Set(
    (await sql<{ k: string }[]>`SELECT storage_key AS k FROM files WHERE storage_key IS NOT NULL UNION ALL SELECT thumb_key FROM files WHERE thumb_key IS NOT NULL`).map(
      (r) => r.k,
    ),
  );
  // Staged uploads belong to an upload still in progress; any other staged copy (left when deleting it failed
  // after an upload finished or was cancelled) is stray too.
  for (const u of await sql<{ k: string }[]>`SELECT tmp_key AS k FROM uploads WHERE status = 'uploading'`) known.add(u.k);
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  for (const prefix of ['ws/', 'thumbs/', 'uploads/']) {
    for await (const obj of store.list(prefix)) {
      if (!known.has(obj.key) && obj.lastModified && obj.lastModified.getTime() < dayAgo) {
        await store.delete(obj.key);
        report.strayObjects++;
      }
    }
  }

  // 3. Uploads that never completed within 24 hours: abort the multipart upload and forget them.
  const stale = await sql<{ id: string; tmp_key: string; s3_upload_id: string | null }[]>`
    SELECT id, tmp_key, s3_upload_id FROM uploads
    WHERE status IN ('uploading', 'failed') AND updated_at < now() - interval '24 hours'`;
  for (const u of stale) {
    if (u.s3_upload_id) await store.abortMultipart(u.tmp_key, u.s3_upload_id).catch(() => undefined);
    await store.delete(u.tmp_key).catch(() => undefined);
    await sql`UPDATE uploads SET status = 'expired', updated_at = now() WHERE id = ${u.id}`;
    report.staleUploads++;
  }
  // Multipart uploads in storage that no open upload owns. An open one is judged above by its last activity:
  // a big upload resumed the next day started more than 24 hours ago but is still moving.
  const owned = new Set(
    (await sql<{ id: string }[]>`SELECT s3_upload_id AS id FROM uploads WHERE status = 'uploading' AND s3_upload_id IS NOT NULL`).map((u) => u.id),
  );
  for (const mp of await store.listMultipartUploads('uploads/')) {
    if (owned.has(mp.uploadId)) continue;
    if (mp.initiated && mp.initiated.getTime() < dayAgo) {
      await store.abortMultipart(mp.key, mp.uploadId).catch(() => undefined);
      report.staleUploads++;
    }
  }

  // 4. Visitor questions past each workspace's retention period.
  const del = await sql`
    DELETE FROM questions q USING bots b, workspaces w
    WHERE q.bot_id = b.id AND b.workspace_id = w.id
      AND q.created_at < now() - make_interval(days => w.retention_days)`;
  report.oldQuestions = del.count;
  await sql`
    DELETE FROM conversations c USING bots b, workspaces w
    WHERE c.bot_id = b.id AND b.workspace_id = w.id AND c.last_seen_at < now() - make_interval(days => w.retention_days)`;

  log.info(report, 'housekeeping done');
  return report;
}
