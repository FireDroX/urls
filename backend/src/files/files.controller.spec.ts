import { Readable, Writable } from 'node:stream';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signDownloadToken } from '../common/download-token.js';
import { DownloadTokenInvalidException } from '../common/exceptions/files/download-token-invalid.exception.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { FilesController } from './files.controller.js';
import { FileDeletionService } from './services/file-deletion.service.js';
import { FilesAdminService } from './services/files-admin.service.js';

const SECRET = 's'.repeat(32);
const ETAG = '"etag"';

function tokenFor(fileId: string, expiresAt = Date.now() / 1000 + 60): string {
  return signDownloadToken({ scope: 'file', fileId, expiresAt }, SECRET);
}

function request(headers: Record<string, string> = {}): Request {
  return {
    method: 'GET',
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

function response() {
  const status = vi.fn();
  const res = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  }) as Writable & Record<string, unknown>;
  status.mockReturnValue(res);
  const set = vi.fn(() => res);
  Object.assign(res, { removeHeader: vi.fn(), set, status });
  return { res: res as unknown as Response, status, set };
}

describe('FilesController content route', () => {
  let controller: FilesController;
  let repository: { findByPublicIdWithLink: ReturnType<typeof vi.fn> };
  let storage: {
    stat: ReturnType<typeof vi.fn>;
    openStream: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    repository = {
      findByPublicIdWithLink: vi.fn().mockResolvedValue({
        publicId: 'file1234',
        s3Key: 'files/file1234',
        name: 'a.txt',
        mime: 'text/plain',
        status: 'ready',
      }),
    };
    storage = {
      stat: vi.fn().mockResolvedValue({
        size: 10,
        etag: ETAG,
        lastModified: new Date('2026-01-01T00:00:00Z'),
      }),
      openStream: vi.fn().mockResolvedValue(Readable.from(['0123456789'])),
    };
    const module = await Test.createTestingModule({
      controllers: [FilesController],
      providers: [
        FilesAdminService,
        { provide: 'FilesRepository', useValue: repository },
        { provide: 'StorageService', useValue: storage },
        { provide: FileDeletionService, useValue: {} },
        { provide: ConfigService, useValue: { getOrThrow: () => SECRET } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(FilesController);
  });

  it('streams the file for a valid token', async () => {
    const { res, status, set } = response();

    await controller.content('file1234', tokenFor('file1234'), request(), res);

    expect(status).toHaveBeenCalledWith(200);
    expect(set).toHaveBeenCalled();
    expect(JSON.stringify(set.mock.calls)).not.toContain('X-Amz-');
    expect(storage.openStream).toHaveBeenCalledWith(
      'files/file1234',
      undefined,
    );
  });

  it.each([
    ['If-None-Match', { 'if-none-match': ETAG }],
    ['Range', { range: 'bytes=0-4' }],
    ['both', { 'if-none-match': ETAG, range: 'bytes=0-4' }],
  ])(
    'answers 403 before 304 and 206 with a bad token (%s)',
    async (_label, headers) => {
      const { res, status } = response();

      await expect(
        controller.content('file1234', 'forged.token', request(headers), res),
      ).rejects.toBeInstanceOf(DownloadTokenInvalidException);

      expect(storage.stat).not.toHaveBeenCalled();
      expect(storage.openStream).not.toHaveBeenCalled();
      expect(status).not.toHaveBeenCalled();
    },
  );

  it('answers 304 for a valid token and a matching ETag, without opening the object', async () => {
    const { res, status } = response();

    await controller.content(
      'file1234',
      tokenFor('file1234'),
      request({ 'if-none-match': ETAG }),
      res,
    );

    expect(status).toHaveBeenCalledWith(304);
    expect(storage.openStream).not.toHaveBeenCalled();
  });

  it('opens the requested range for a 206', async () => {
    const { res, status } = response();

    await controller.content(
      'file1234',
      tokenFor('file1234'),
      request({ range: 'bytes=0-4' }),
      res,
    );

    expect(status).toHaveBeenCalledWith(206);
    expect(storage.openStream).toHaveBeenCalledWith('files/file1234', {
      start: 0,
      end: 4,
    });
  });
});
