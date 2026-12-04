import type { Sql } from '@sutra/db';
import { buildSynonymMap, parseOwnerSynonyms, type BotScope } from '@sutra/engine';

interface Cached {
  gen: number;
  scope: BotScope;
  processing: boolean;
  at: number;
}

const cache = new Map<string, Cached>();

/** Everything one bot may search. Cached per bot until its documents change (cache generation). */
export async function loadScope(sql: Sql, botId: string): Promise<{ scope: BotScope; gen: number; processing: boolean } | null> {
  const [bot] = await sql<{ id: string; workspace_id: string; cache_generation: number; settings: { synonyms?: string } }[]>`
    SELECT id, workspace_id, cache_generation, settings FROM bots WHERE id = ${botId}`;
  if (!bot) return null;
  const hit = cache.get(botId);
  if (hit && hit.gen === bot.cache_generation && (!hit.processing || Date.now() - hit.at < 5000)) {
    return { scope: hit.scope, gen: hit.gen, processing: hit.processing };
  }
  const rows = await sql<{ file_id: string; category_id: string | null; status: string }[]>`
    SELECT d.file_id, d.category_id, f.status
    FROM documents d JOIN files f ON f.id = d.file_id
    WHERE d.bot_id = ${botId} AND d.deleted_at IS NULL AND f.status IN ('ready', 'processing')`;
  const fileIds = [...new Set(rows.map((r) => r.file_id))];
  const categoryFiles = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.category_id) continue;
    const list = categoryFiles.get(r.category_id) ?? [];
    if (!list.includes(r.file_id)) list.push(r.file_id);
    categoryFiles.set(r.category_id, list);
  }
  const scope: BotScope = {
    botId,
    workspaceId: bot.workspace_id,
    fileIds,
    categoryFiles,
    synonyms: buildSynonymMap(parseOwnerSynonyms(bot.settings?.synonyms ?? '')),
  };
  const processing = rows.some((r) => r.status === 'processing');
  cache.set(botId, { gen: bot.cache_generation, scope, processing, at: Date.now() });
  return { scope, gen: bot.cache_generation, processing };
}

export function forgetScope(botId: string): void {
  cache.delete(botId);
}
