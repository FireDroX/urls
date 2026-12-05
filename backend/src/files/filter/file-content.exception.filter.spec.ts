import type { ArgumentsHost } from '@nestjs/common';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { DownloadTokenInvalidException } from '../../common/exceptions/files/download-token-invalid.exception.js';
import { FileNotFoundException } from '../../common/exceptions/files/file-not-found.exception.js';
import { FileNotReadyException } from '../../common/exceptions/files/file-not-ready.exception.js';
import { StorageUnavailableException } from '../../common/exceptions/storage/storage-unavailable.exception.js';
import { StoredObjectNotFoundException } from '../../common/exceptions/storage/stored-object-not-found.exception.js';
import { FileContentExceptionFilter } from './file-content.exception.filter.js';

function build(headersSent = false) {
  const status = vi.fn();
  const json = vi.fn();
  const destroy = vi.fn();
  const response = {
    status,
    json,
    destroy,
    headersSent,
  } as unknown as Response;
  status.mockReturnValue(response);
  const host = {
    switchToHttp: () => ({ getResponse: () => response }),
  } as unknown as ArgumentsHost;
  return { status, json, destroy, host };
}

function respondTo(exception: Error): { status: number; body: unknown } {
  const { status, json, host } = build();
  new FileContentExceptionFilter().catch(exception, host);
  return {
    status: status.mock.calls[0][0] as number,
    body: json.mock.calls[0][0],
  };
}

describe('FileContentExceptionFilter', () => {
  it.each([
    [new DownloadTokenInvalidException(), 403],
    [new FileNotFoundException(), 404],
    [new StoredObjectNotFoundException(), 404],
    [new FileNotReadyException(), 409],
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
    expect(respondTo(new Error('SQL syntax near files'))).toEqual({
      status: 500,
      body: { error: 'Internal server error' },
    });
  });

  it('destroys the response instead of writing once headers are sent', () => {
    const { status, json, destroy, host } = build(true);

    new FileContentExceptionFilter().catch(new Error('boom'), host);

    expect(destroy).toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
    expect(json).not.toHaveBeenCalled();
  });
});
