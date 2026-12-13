import {
  askRequestSchema,
  createConversationRequestSchema,
  listConversationsQuerySchema,
  listMessagesQuerySchema,
  renameConversationRequestSchema,
} from '@doclens/contracts';
import { Router, type Request, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { createSemaphore } from '../../lib/semaphore.js';
import { authenticatedUser, requireAuth } from '../auth/auth.middleware.js';
import type { AuthService } from '../auth/auth.service.js';
import type { SessionCookieConfig } from '../auth/session-cookie.js';
import type { ConversationsService } from './conversations.service.js';

export interface ChatLimits {
  /** Hard bound on one answer (embedding + retrieval + generation + validation retry). */
  deadlineMs: number;
  /** Answers being produced at once per API process; more get 503. */
  concurrency: number;
  /** Questions per user per 15 minutes. */
  perUserPerWindow: number;
}

export interface ConversationsRouterOptions {
  service: ConversationsService;
  auth: AuthService;
  cookie: SessionCookieConfig;
  chat: ChatLimits;
}

const WINDOW_MS = 15 * 60 * 1000;
const idSchema = z.uuid();

function conversationId(req: Request): string {
  const parsed = idSchema.safeParse(req.params.id);
  if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'Conversation not found.');
  return parsed.data;
}

function idempotencyKey(req: Request): string | undefined {
  const value = req.get('idempotency-key');
  if (value === undefined) return undefined;
  const parsed = idSchema.safeParse(value);
  if (!parsed.success)
    throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key must be a UUID.');
  return parsed.data.toLowerCase();
}

function askGuards(chat: ChatLimits, service: ConversationsService): RequestHandler[] {
  const slots = createSemaphore(chat.concurrency);
  const perUser = rateLimit({
    windowMs: WINDOW_MS,
    limit: chat.perUserPerWindow,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `user:${authenticatedUser(req).id}`,
    // Count only attempts that reached provider work (they may have cost provider calls),
    // whatever their outcome. Invalid input, 404s, not-ready documents, in-progress duplicates
    // and idempotent replays never reach it and are refunded after the response.
    skipFailedRequests: true,
    requestWasSuccessful: (_req, res) => res.locals.providerWorkStarted === true,
    handler: (_req, res, next) => {
      res.set('Retry-After', String(WINDOW_MS / 1000));
      next(new AppError(429, 'RATE_LIMITED', 'Too many questions. Please try again later.'));
    },
  });
  const slot: RequestHandler = (_req, res, next) => {
    const release = slots.tryAcquire();
    if (!release) {
      res.set('Retry-After', '5');
      next(
        new AppError(
          503,
          'SERVICE_UNAVAILABLE',
          'Too many questions are being answered. Please try again shortly.',
        ),
      );
      return;
    }
    res.on('close', release);
    next();
  };
  // The concurrency slot is checked first, so "server busy" rejections never count against
  // the user's quota.
  // Completed idempotent requests are replayed before the limiter: they cost nothing.
  const replay: RequestHandler = async (req, res, next) => {
    const key = idempotencyKey(req);
    if (key === undefined) {
      next();
      return;
    }
    const stored = await service.replay(
      authenticatedUser(req).id,
      conversationId(req),
      askRequestSchema.parse(req.body),
      key,
    );
    if (stored) res.json(stored);
    else next();
  };
  return [slot, replay, perUser];
}

export function conversationsRouter({
  service,
  auth,
  cookie,
  chat,
}: ConversationsRouterOptions): Router {
  const router = Router();
  router.use(requireAuth(auth, cookie));

  router.get('/', async (req, res) => {
    const query = listConversationsQuerySchema.parse(req.query);
    res.json(await service.list(authenticatedUser(req).id, query.limit, query.cursor));
  });

  router.post('/', async (req, res) => {
    const body = createConversationRequestSchema.parse(req.body ?? {});
    res
      .status(201)
      .json({ conversation: await service.create(authenticatedUser(req).id, body.title) });
  });

  router.get('/:id', async (req, res) => {
    res.json(await service.get(authenticatedUser(req).id, conversationId(req), 50));
  });

  router.get('/:id/messages', async (req, res) => {
    const query = listMessagesQuerySchema.parse(req.query);
    res.json(
      await service.messages(
        authenticatedUser(req).id,
        conversationId(req),
        query.limit,
        query.cursor,
      ),
    );
  });

  router.patch('/:id', async (req, res) => {
    const id = conversationId(req);
    const body = renameConversationRequestSchema.parse(req.body);
    res.json({ conversation: await service.rename(authenticatedUser(req).id, id, body.title) });
  });

  router.delete('/:id', async (req, res) => {
    await service.remove(authenticatedUser(req).id, conversationId(req));
    res.status(204).end();
  });

  router.post('/:id/messages', ...askGuards(chat, service), async (req, res) => {
    const id = conversationId(req);
    const key = idempotencyKey(req);
    const input = askRequestSchema.parse(req.body);
    // Client disconnects cancel provider calls; the deadline bounds the whole answer.
    const disconnected = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) disconnected.abort(new Error('client disconnected'));
    });
    const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(chat.deadlineMs)]);
    res.json(
      await service.ask(authenticatedUser(req).id, id, input, key, signal, () => {
        res.locals.providerWorkStarted = true;
      }),
    );
  });

  return router;
}
