import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import type PgBoss from 'pg-boss';
import { ExtractError, LIMITS } from '@sutra/engine/extract/index';
import { PRODUCT_DESCRIPTION, PRODUCT_NAME } from '@sutra/shared';
import { config, REPO_ROOT } from './config';
import type { AppContext } from './context';
import type { EventHub } from './events';
import { readSession } from './lib/auth';
import { randomToken } from './lib/security';
import { authRoutes } from './routes/auth';
import { brandRoutes } from './routes/brand';
import { dashboardRoutes } from './routes/dashboard';
import { extraRoutes } from './routes/extras';
import { healthRoutes } from './routes/health';
import { leadRoutes } from './routes/leads';
import { restRoutes } from './routes/rest';
import { HttpError } from './routes/util';
import { v1Routes } from './routes/v1';
import { QuotaError } from './services/files';
import { assertWritable } from './services/billing/enforce';

const PUBLIC_DIR = join(REPO_ROOT, 'apps/api/public');

export interface AppDeps {
  ctx: AppContext;
  boss: PgBoss;
  hub: EventHub;
  /** Extra route plugins (leads, share pages, transcripts…) registered by later features. */
  extra?: ((app: FastifyInstance) => Promise<void>)[];
}

export async function buildApp({ ctx, boss, hub, extra = [] }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: ctx.log as unknown as FastifyBaseLogger,
    // Fastify's own request lines are off: one line per request is written in onResponse below.
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: '127.0.0.1',
    bodyLimit: 1024 * 1024,
    // Signed source-viewer tokens are longer than the default 100-character limit.
    routerOptions: { maxParamLength: 2048 },
    genReqId: (req) => {
      const given = req.headers['x-request-id'];
      return typeof given === 'string' && /^[\w-]{6,64}$/.test(given) ? given : randomToken(9);
    },
  });

  // One short line per request: method, route, status, time (req.log adds the request id). Never bodies, never query strings.
  app.addHook('onResponse', async (req, reply) => {
    if (req.url === '/healthz') return;
    req.log.info({ method: req.method, route: req.routeOptions.url ?? 'unmatched', status: reply.statusCode, ms: Math.round(reply.elapsedTime) }, 'request');
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    if (!reply.hasHeader('cache-control') && req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });

  await app.register(cookie, { secret: config.sessionSecret });
  await app.register(multipart, { limits: { fileSize: LIMITS.maxFileBytes, files: 1, fields: 12, fieldSize: 4096 } });

  // Public endpoints are called from customers' sites. Dashboard endpoints are same-origin only.
  await app.register(cors, {
    delegator: (req, cb) => {
      const path = req.url ?? '';
      if (path.startsWith('/v1/') || path.startsWith('/widget.js') || path.startsWith('/b/')) {
        cb(null, {
          origin: true,
          methods: ['GET', 'POST', 'OPTIONS'],
          allowedHeaders: ['content-type', 'x-sutra-key', 'x-sutra-channel', 'x-sutra-visitor', 'authorization'],
          maxAge: 600,
        });
      } else cb(null, { origin: false });
    },
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: `${PRODUCT_NAME} API`,
        version: '1.0.0',
        description: `${PRODUCT_DESCRIPTION}\n\nBrowsers use a **publishable key** (\`X-Sutra-Key: pk_…\`) that only works from the bot's allowed websites. Servers use a **secret key** (\`Authorization: Bearer sk_live_…\`) created in the dashboard under Settings → API keys.`,
      },
      servers: [{ url: config.publicUrl }],
      components: {
        securitySchemes: {
          secretKey: { type: 'http', scheme: 'bearer', description: 'sk_live_… from Settings → API keys' },
          publishableKey: { type: 'apiKey', in: 'header', name: 'X-Sutra-Key', description: 'pk_… from Install' },
        },
      },
      tags: [
        { name: 'answers', description: 'Ask questions' },
        { name: 'documents', description: 'Upload and manage documents' },
        { name: 'categories', description: 'Group documents' },
        { name: 'faqs', description: 'Questions with fixed answers' },
        { name: 'bots', description: 'Your bots' },
      ],
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs', uiConfig: { docExpansion: 'list', deepLinking: true } });

  app.decorateRequest('user', null);
  app.addHook('preHandler', async (req) => {
    if (req.url.startsWith('/api/') && !req.url.startsWith('/api/auth/login') && !req.url.startsWith('/api/auth/signup')) {
      req.user = await readSession(ctx.sql, req);
      // Billing modes: demo sessions in the sample workspace are read-only. One check here covers every route,
      // including ones added later.
      assertWritable(req.user, req.method, req.routeOptions.url);
    }
  });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    if (err instanceof QuotaError) return reply.code(413).send({ error: { code: 'quota', message: err.message } });
    if (err instanceof ExtractError) return reply.code(400).send({ error: { code: 'unreadable', message: err.friendly } });
    if (err.validation) {
      return reply.code(400).send({ error: { code: 'invalid', message: 'Some fields are missing or not valid.', fields: err.validation.map((v) => v.instancePath || v.params) } });
    }
    if (err.code === 'FST_REQ_FILE_TOO_LARGE' || err.code === 'FST_FILES_LIMIT') {
      return reply.code(413).send({ error: { code: 'too_large', message: 'This file is larger than 200 MB, the limit per file.' } });
    }
    if (err.code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') return reply.code(400).send({ error: { code: 'invalid', message: 'Send the file as multipart/form-data.' } });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: { code: 'bad_request', message: 'That request could not be understood.' } });
    req.log.error({ route: req.routeOptions.url, err: err.message, stack: err.stack?.split('\n').slice(0, 4).join(' | ') }, 'request failed');
    return reply.code(500).send({ error: { code: 'server', message: 'Something went wrong on our side. Please try again.', requestId: req.id } });
  });

  app.setNotFoundHandler((req, reply) => reply.code(404).send({ error: { code: 'not_found', message: 'Not found.' } }));

  // The widget script: one file, cached briefly, served pre-compressed when available.
  app.get('/widget.js', { schema: { hide: true } }, async (req, reply) => {
    const file = join(PUBLIC_DIR, 'widget.js');
    if (!existsSync(file)) throw new HttpError(503, 'The widget has not been built yet. Run "pnpm build:widget".');
    const st = statSync(file);
    const etag = `"${createHash('sha1').update(`${st.size}:${st.mtimeMs}`).digest('hex').slice(0, 16)}"`;
    reply.header('content-type', 'application/javascript; charset=utf-8').header('cache-control', 'public, max-age=300').header('etag', etag).header('vary', 'Accept-Encoding');
    reply.header('cross-origin-resource-policy', 'cross-origin');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    const gz = `${file}.gz`;
    if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')) && existsSync(gz) && statSync(gz).mtimeMs >= st.mtimeMs) {
      reply.header('content-encoding', 'gzip');
      return reply.send(readFileSync(gz));
    }
    return reply.send(readFileSync(file));
  });

  await healthRoutes(app, ctx);
  await authRoutes(app, ctx);
  await (await import('./routes/ai-plugin')).aiPluginRoutes(app);
  await v1Routes(app, ctx);
  await restRoutes(app, ctx, boss);
  await dashboardRoutes(app, ctx, boss, hub);
  await brandRoutes(app, ctx);
  await (await import('./routes/uploads')).uploadRoutes(app, ctx, boss);
  await leadRoutes(app, ctx, hub);
  await extraRoutes(app, ctx);
  await (await import('./routes/billing')).billingRoutes(app, ctx);
  await (await import('./routes/billing-pay')).billingPayRoutes(app, ctx);
  await (await import('./routes/export')).exportRoutes(app, ctx);
  await (await import('./routes/gaps')).gapRoutes(app, ctx);
  for (const register of extra) await register(app);
  return app;
}
