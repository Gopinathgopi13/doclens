import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { describeAskError } from './ask-errors';

describe('describeAskError', () => {
  it.each([
    [new ApiError(503, 'SERVICE_UNAVAILABLE', 'Busy.'), 'DocLens is busy', true],
    [new ApiError(503, 'PROVIDER_UNAVAILABLE', 'Down.'), 'The AI provider is unavailable', true],
    [new ApiError(409, 'REQUEST_IN_PROGRESS', 'Wait.'), 'Still working on this question', true],
    [new ApiError(429, 'RATE_LIMITED', 'Slow down.'), 'Question limit reached', true],
    [new ApiError(0, 'NETWORK_ERROR', 'Offline.'), 'Connection problem', true],
    [new ApiError(409, 'VERSION_CONFLICT', 'Replaced.'), 'A document changed', false],
    [new ApiError(404, 'NOT_FOUND', 'Conversation not found.'), 'This conversation is gone', false],
    [
      new ApiError(404, 'NOT_FOUND', 'Document not found.'),
      'A selected document is no longer available',
      false,
    ],
    [new ApiError(400, 'VALIDATION_ERROR', 'Bad.'), 'This question can’t be sent', false],
    [new DOMException('t', 'TimeoutError'), 'No answer in time', true],
  ])('%s', (error, title, retryable) => {
    expect(describeAskError(error)).toMatchObject({ title, retryable });
  });
});
