import type { ArgumentsHost } from '@nestjs/common';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { DownloadTokenInvalidException } from '../../common/exceptions/files/download-token-invalid.exception.js';
import { ShareNotFoundException } from '../../common/exceptions/shares/share-not-found.exception.js';
import { StorageUnavailableException } from '../../common/exceptions/storage/storage-unavailable.exception.js';
import { StoredObjectNotFoundException } from '../../common/exceptions/storage/stored-object-not-found.exception.js';
import { ShareContentExceptionFilter } from './share-content.exception.filter.js';

function respondTo(exception: Error): { status: number; body: unknown } {
  const status = vi.fn();
  const json = vi.fn();
  const response = { status, json, headersSent: false } as unknown as Response;
  status.mockReturnValue(response);
  const host = {
    switchToHttp: () => ({ getResponse: () => response }),
  } as unknown as ArgumentsHost;
  new ShareContentExceptionFilter().catch(exception, host);
  return {
    status: status.mock.calls[0][0] as number,
    body: json.mock.calls[0][0],
  };
}

describe('ShareContentExceptionFilter', () => {
  it.each([
    [new DownloadTokenInvalidException(), 403],
    [new ShareNotFoundException(), 404],
    [new StoredObjectNotFoundException(), 404],
  ])('maps %s to its status', (exception, expected) => {
    expect(respondTo(exception)).toEqual({
      status: expected,
      body: { error: exception.message },
    });
  });

  it('answers 502 with a fixed body when the storage is unreachable', () => {
    expect(respondTo(new StorageUnavailableException())).toEqual({
      status: 502,
      body: { error: 'Storage unavailable' },
    });
  });

  it('answers 500 without the internal message for an unknown error', () => {
    expect(respondTo(new Error('SQL syntax near links'))).toEqual({
      status: 500,
      body: { error: 'Internal server error' },
    });
  });
});
