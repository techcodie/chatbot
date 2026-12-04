import type { FastifyInstance } from 'fastify';
import { aiPlugin } from '../services/ai-plugin';
import { requireUser } from './util';

/**
 * Tells the signed-in owner whether the server-wide AI plugin is on, and which host receives visitor
 * questions and passages, for the privacy notice on the Settings page. Never the keys. Read-only:
 * the switch lives in the server's environment.
 */
export async function aiPluginRoutes(app: FastifyInstance): Promise<void> {
  // Built at start, so a misconfigured switch and keys near their rotate-by date show up in the logs at once.
  const plugin = aiPlugin();
  app.get('/api/ai-plugin', { schema: { hide: true } }, async (req) => {
    requireUser(req);
    return plugin.status();
  });
}
