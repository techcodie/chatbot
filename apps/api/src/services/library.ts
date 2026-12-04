import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sql } from '@sutra/db';
import { originalKey, sha256File, storeOriginalFromFile, type ObjectStore } from '@sutra/storage';
import { config } from '../config';
import { bumpBot } from './files';

export interface LibraryManifest {
  categories: { slug: string; name: string; swatch: string; description: string }[];
  books: { file: string; title: string; author: string; year: number; category: string; gutenberg: number }[];
}

export function readManifest(): LibraryManifest {
  return JSON.parse(readFileSync(join(config.libraryDir, 'library.json'), 'utf8')) as LibraryManifest;
}

/**
 * Stores each library book once for everyone (workspace_id NULL). Returns file ids by book file name
 * and the ids that still need reading.
 */
export async function ensureLibraryFiles(sql: Sql, store: ObjectStore): Promise<{ byBook: Map<string, string>; toRead: string[] }> {
  const manifest = readManifest();
  const byBook = new Map<string, string>();
  const toRead: string[] = [];
  for (const book of manifest.books) {
    const path = join(config.libraryDir, book.file);
    const sha = await sha256File(path);
    const [existing] = await sql<{ id: string; status: string }[]>`SELECT id, status FROM files WHERE workspace_id IS NULL AND sha256 = ${sha}`;
    if (existing) {
      byBook.set(book.file, existing.id);
      if (existing.status !== 'ready') toRead.push(existing.id);
      continue;
    }
    const key = originalKey(null, sha.toString('hex'));
    const stored = await storeOriginalFromFile(store, key, path, 'txt', 'text/plain; charset=utf-8');
    const { size } = await import('node:fs/promises').then((m) => m.stat(path));
    const meta = { title: book.title, author: book.author, year: book.year, gutenberg: book.gutenberg, library: true };
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO files (workspace_id, sha256, kind, mime, size_bytes, storage_key, stored_bytes, gzipped, meta)
      VALUES (NULL, ${sha}, 'txt', 'text/plain; charset=utf-8', ${size}, ${key}, ${stored.storedBytes}, ${stored.gzipped}, ${sql.json(meta as never)})
      ON CONFLICT (workspace_id, sha256) DO UPDATE SET updated_at = now()
      RETURNING id`;
    byBook.set(book.file, row!.id);
    toRead.push(row!.id);
  }
  return { byBook, toRead };
}

/** Adds the shared library to a bot: its categories, and document rows that point at shared files. */
export async function addLibraryToBot(sql: Sql, store: ObjectStore, botId: string): Promise<{ categories: number; documents: number; toRead: string[] }> {
  const manifest = readManifest();
  const [bot] = await sql<{ workspace_id: string }[]>`SELECT workspace_id FROM bots WHERE id = ${botId}`;
  if (!bot) throw new Error('bot not found');
  const { byBook, toRead } = await ensureLibraryFiles(sql, store);
  const catIds = new Map<string, string>();
  let position = (await sql<{ n: number }[]>`SELECT coalesce(max(position), -1)::int + 1 AS n FROM categories WHERE bot_id = ${botId}`)[0]?.n ?? 0;
  for (const c of manifest.categories) {
    const [existing] = await sql<{ id: string }[]>`SELECT id FROM categories WHERE bot_id = ${botId} AND name = ${c.name} AND deleted_at IS NULL`;
    if (existing) {
      catIds.set(c.slug, existing.id);
      continue;
    }
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO categories (workspace_id, bot_id, name, description, swatch, position)
      VALUES (${bot.workspace_id}, ${botId}, ${c.name}, ${c.description}, ${c.swatch}, ${position++}) RETURNING id`;
    catIds.set(c.slug, row!.id);
  }
  let documents = 0;
  for (const book of manifest.books) {
    const fileId = byBook.get(book.file)!;
    const [has] = await sql<{ id: string }[]>`SELECT id FROM documents WHERE bot_id = ${botId} AND file_id = ${fileId} AND deleted_at IS NULL`;
    if (has) continue;
    await sql`
      INSERT INTO documents (workspace_id, bot_id, category_id, file_id, title, original_name, is_library)
      VALUES (${bot.workspace_id}, ${botId}, ${catIds.get(book.category) ?? null}, ${fileId}, ${book.title}, ${book.file.split('/').pop() ?? book.file}, true)`;
    documents++;
  }
  await bumpBot(sql, botId);
  return { categories: catIds.size, documents, toRead };
}
