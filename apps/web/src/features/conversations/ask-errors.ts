import { ApiError } from '@/lib/api';

export interface AskFailure {
  title: string;
  detail: string;
  /** Retrying with the same Idempotency-Key is safe and may succeed. */
  retryable: boolean;
}

/** Maps a failed ask to an explanation and whether "Try again" makes sense. */
export function describeAskError(error: unknown): AskFailure {
  if ((error as { name?: string } | null)?.name === 'TimeoutError') {
    return {
      title: 'No answer in time',
      detail:
        'DocLens didn’t respond within two minutes. Try again; if an answer was produced meanwhile, you’ll get it.',
      retryable: true,
    };
  }
  if (!(error instanceof ApiError)) {
    return {
      title: 'Something went wrong',
      detail: 'Your question wasn’t answered. Try again.',
      retryable: true,
    };
  }
  switch (error.code) {
    case 'NETWORK_ERROR':
      return { title: 'Connection problem', detail: error.message, retryable: true };
    case 'RATE_LIMITED':
      return {
        title: 'Question limit reached',
        detail: `${error.message} Your question is kept below; try again later.`,
        retryable: true,
      };
    case 'SERVICE_UNAVAILABLE':
      return {
        title: 'DocLens is busy',
        detail: `${error.message} Wait a moment and try again.`,
        retryable: true,
      };
    case 'PROVIDER_UNAVAILABLE':
      return {
        title: 'The AI provider is unavailable',
        detail: `${error.message} Nothing was saved; try again shortly.`,
        retryable: true,
      };
    case 'REQUEST_TIMEOUT':
      return { title: 'No answer in time', detail: error.message, retryable: true };
    case 'REQUEST_IN_PROGRESS':
      return {
        title: 'Still working on this question',
        detail:
          'This question is already being answered. Try again in a few seconds to get the result.',
        retryable: true,
      };
    case 'VERSION_CONFLICT':
      return {
        title: 'A document changed',
        detail: `${error.message} Your question wasn’t saved. Check the selected documents and ask again.`,
        retryable: false,
      };
    case 'NOT_FOUND':
      // The API also answers 404 when a selected document is no longer visible (deleted
      // elsewhere); then the conversation itself is intact and only the selection needs fixing.
      if (error.message === 'Document not found.') {
        return {
          title: 'A selected document is no longer available',
          detail:
            'It may have been deleted. Your question wasn’t saved. Check the selected documents and ask again.',
          retryable: false,
        };
      }
      return {
        title: 'This conversation is gone',
        detail:
          'It was deleted, possibly because a document it used was replaced or deleted. Start a new conversation.',
        retryable: false,
      };
    case 'VALIDATION_ERROR':
      return { title: 'This question can’t be sent', detail: error.message, retryable: false };
    default:
      return {
        title: 'Something went wrong',
        detail: error.message,
        retryable: error.status >= 500,
      };
  }
}
