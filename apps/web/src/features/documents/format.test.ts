import { describe, expect, it } from 'vitest';
import type { Document } from '@doclens/contracts';
import {
  documentPhase,
  ERROR_TEXT,
  formatBytes,
  isInFlight,
  pollInterval,
  warningSentence,
} from './format';

const version = (status: 'queued' | 'processing' | 'ready' | 'failed') => ({
  id: '00000000-0000-4000-8000-000000000001',
  versionNo: 1,
  filename: 'a.pdf',
  byteSize: 10,
  pageCount: null,
  status,
  errorCode: null,
  warnings: [],
  createdAt: '2026-12-12T00:00:00.000Z',
});

const doc = (pending: ReturnType<typeof version> | null): Document => ({
  id: '00000000-0000-4000-8000-000000000002',
  title: 'A',
  status: 'processing',
  activeVersion: null,
  pendingVersion: pending,
  createdAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
});

describe('document formatting', () => {
  it('polls only while a pending version can still change', () => {
    expect(isInFlight(doc(version('queued')))).toBe(true);
    expect(isInFlight(doc(version('processing')))).toBe(true);
    expect(isInFlight(doc(version('failed')))).toBe(false);
    expect(isInFlight(doc(null))).toBe(false);
  });

  it('formats sizes and warnings in plain language', () => {
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3.5 * 1024 * 1024)).toBe('3.5 MB');
    expect(warningSentence({ code: 'NO_TEXT_PAGE', page: 4, message: '' })).toBe(
      'Page 4 looks scanned, so its content can’t be searched.',
    );
  });
});

describe('document lifecycle presentation', () => {
  const ready = { ...version('ready'), versionNo: 1 };
  const base = doc(null);

  it('distinguishes initial processing from replacement processing', () => {
    expect(documentPhase({ ...base, pendingVersion: version('processing') })).toEqual({
      kind: 'initial-processing',
    });
    expect(documentPhase({ ...base, activeVersion: ready })).toEqual({ kind: 'ready' });
    expect(
      documentPhase({
        ...base,
        activeVersion: ready,
        pendingVersion: { ...version('queued'), versionNo: 2 },
      }),
    ).toEqual({ kind: 'replacing', activeNo: 1, pendingNo: 2 });
  });

  it('keeps the active version visible when a replacement fails, with a plain reason', () => {
    const failed = { ...version('failed'), versionNo: 2, errorCode: 'ENCRYPTED_PDF' as const };
    expect(documentPhase({ ...base, activeVersion: ready, pendingVersion: failed })).toEqual({
      kind: 'replace-failed',
      activeNo: 1,
      pendingNo: 2,
      reason: ERROR_TEXT.ENCRYPTED_PDF,
    });
    expect(documentPhase({ ...base, pendingVersion: { ...failed, errorCode: null } })).toEqual({
      kind: 'initial-failed',
      reason: ERROR_TEXT.PROCESSING_FAILED,
    });
  });

  it('polls quickly for new work, slower for long-running work, and not at all when settled', () => {
    const now = Date.parse('2026-12-12T00:10:00.000Z');
    const fresh = {
      ...base,
      pendingVersion: { ...version('processing'), createdAt: '2026-12-12T00:09:30.000Z' },
    };
    const old = {
      ...base,
      pendingVersion: { ...version('processing'), createdAt: '2026-12-12T00:01:00.000Z' },
    };
    expect(pollInterval([fresh], now)).toBe(2_000);
    expect(pollInterval([old], now)).toBe(6_000);
    expect(pollInterval([{ ...base, activeVersion: ready }], now)).toBe(false);
    expect(pollInterval([{ ...base, pendingVersion: version('failed') }], now)).toBe(false);
  });
});
