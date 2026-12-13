import { z } from 'zod';

export const QUESTION_MAX_LENGTH = 2000;
export const DOCUMENTS_PER_QUESTION_MAX = 20;
export const PAGE_SIZE_MAX = 100;

export const conversationSchema = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Conversation = z.infer<typeof conversationSchema>;

/**
 * Built entirely server-side from stored chunks: document, version, filename and page come
 * from the database, the excerpt is the validated quote. Nothing here is model-provided.
 */
export const citationSchema = z.object({
  number: z.number().int().positive(),
  documentId: z.uuid(),
  versionId: z.uuid(),
  filename: z.string(),
  page: z.number().int().positive(),
  excerpt: z.string(),
});
export type Citation = z.infer<typeof citationSchema>;

export const answerStatusSchema = z.enum(['answered', 'insufficient_evidence']);
export type AnswerStatus = z.infer<typeof answerStatusSchema>;

export const messageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  /** Assistant messages only. */
  status: answerStatusSchema.nullable(),
  citations: z.array(citationSchema),
  createdAt: z.iso.datetime(),
});
export type Message = z.infer<typeof messageSchema>;

const pageQuery = {
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(20),
  /** Opaque cursor from the previous page. */
  cursor: z.string().max(200).optional(),
};

export const listConversationsQuerySchema = z.strictObject(pageQuery);
export const listConversationsResponseSchema = z.object({
  conversations: z.array(conversationSchema),
  nextCursor: z.string().nullable(),
});
export type ListConversationsResponse = z.infer<typeof listConversationsResponseSchema>;

export const createConversationRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
});
export const conversationResponseSchema = z.object({ conversation: conversationSchema });

export const renameConversationRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
});

/** Messages newest first; pass nextCursor to page further back in history. */
export const listMessagesQuerySchema = z.strictObject(pageQuery);
export const listMessagesResponseSchema = z.object({
  messages: z.array(messageSchema),
  nextCursor: z.string().nullable(),
});
export type ListMessagesResponse = z.infer<typeof listMessagesResponseSchema>;

export const conversationDetailResponseSchema = z.object({
  conversation: conversationSchema,
  /** The most recent messages, newest first. */
  messages: z.array(messageSchema),
  nextCursor: z.string().nullable(),
});
export type ConversationDetailResponse = z.infer<typeof conversationDetailResponseSchema>;

export const askRequestSchema = z.strictObject({
  question: z.string().trim().min(1).max(QUESTION_MAX_LENGTH),
  /** Explicit scope: never widened server-side. */
  documentIds: z
    .array(z.uuid())
    .min(1)
    .max(DOCUMENTS_PER_QUESTION_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'documentIds must be unique'),
});
export type AskRequest = z.infer<typeof askRequestSchema>;

export const askResponseSchema = z.object({
  status: answerStatusSchema,
  /** Validated answer text with [n] markers matching `citations`, or the abstention text. */
  answer: z.string(),
  citations: z.array(citationSchema),
  userMessage: messageSchema,
  assistantMessage: messageSchema,
});
export type AskResponse = z.infer<typeof askResponseSchema>;
