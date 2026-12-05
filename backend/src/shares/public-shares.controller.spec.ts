import { Readable, Writable } from 'node:stream';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signDownloadToken } from '../common/download-token.js';
import { DownloadTokenInvalidException } from '../common/exceptions/files/download-token-invalid.exception.js';
import { ShareNotFoundException } from '../common/exceptions/shares/share-not-found.exception.js';
import { StorageUnavailableException } from '../common/exceptions/storage/storage-unavailable.exception.js';
import { EventsService } from '../events/services/events.service.js';
import { FilesService } from '../files/services/files.service.js';
import { TurnstileService } from '../security/services/turnstile.service.js';
import { PublicSharesController } from './public-shares.controller.js';
import { PublicSharesService } from './services/public-shares.service.js';

const SECRET = 's'.repeat(32);
const ETAG = '"etag"';

function tokenFor(shareId = 'share123', fileId = 'file1234'): string {
  return signDownloadToken(
    {
      scope: 'share',
      fileId,
      shareId,
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    },
    SECRET,
  );
}

function request(headers: Record<string, string> = {}): Request {
  return {
    method: 'GET',
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

function response() {
  const status = vi.fn();
  const set = vi.fn();
  const res = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  }) as Writable & Record<string, unknown>;
  status.mockReturnValue(res);
  set.mockReturnValue(res);
  Object.assign(res, { removeHeader: vi.fn(), set, status });
  return { res: res as unknown as Response, status, set };
}

describe('PublicSharesController content route', () => {
  let controller: PublicSharesController;
  let repository: {
    findByPublicId: ReturnType<typeof vi.fn>;
    incrementDownloadCount: ReturnType<typeof vi.fn>;
  };
  let files: { findInLink: ReturnType<typeof vi.fn> };
  let events: {
    recordDownload: ReturnType<typeof vi.fn>;
    recordView: ReturnType<typeof vi.fn>;
  };
  let storage: {
    stat: ReturnType<typeof vi.fn>;
    openStream: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    repository = {
      findByPublicId: vi
        .fn()
        .mockResolvedValue({ id: 'share-uuid', disabled: false }),
      incrementDownloadCount: vi.fn(),
    };
    files = {
      findInLink: vi.fn().mockResolvedValue({
        publicId: 'file1234',
        s3Key: 'files/file1234',
        name: 'a.txt',
        mime: 'text/plain',
        status: 'ready',
      }),
    };
    events = { recordDownload: vi.fn(), recordView: vi.fn() };
    storage = {
      stat: vi.fn().mockResolvedValue({
        size: 10,
        etag: ETAG,
        lastModified: new Date('2026-01-01T00:00:00Z'),
      }),
      openStream: vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve(Readable.from(['0123456789'])),
        ),
    };
    const module = await Test.createTestingModule({
      controllers: [PublicSharesController],
      providers: [
        PublicSharesService,
        { provide: 'SharesRepository', useValue: repository },
        { provide: FilesService, useValue: files },
        { provide: EventsService, useValue: events },
        { provide: TurnstileService, useValue: {} },
        { provide: 'StorageService', useValue: storage },
        { provide: ConfigService, useValue: { getOrThrow: () => SECRET } },
      ],
    }).compile();
    controller = module.get(PublicSharesController);
  });

  function expectNoCounting(): void {
    expect(repository.incrementDownloadCount).not.toHaveBeenCalled();
    expect(events.recordDownload).not.toHaveBeenCalled();
    expect(events.recordView).not.toHaveBeenCalled();
  }

  it('streams the file with the download headers and counts nothing', async () => {
    const { res, status, set } = response();

    await controller.content(
      'share123',
      'file1234',
      tokenFor(),
      request(),
      res,
    );

    expect(status).toHaveBeenCalledWith(200);
    const headers = set.mock.calls[0][0] as Record<string, string>;
    expect(headers['Content-Disposition']).toMatch(/^attachment/);
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Content-Security-Policy']).toContain('sandbox');
    expect(headers['Cache-Control']).toBe('private, no-store');
    expect(JSON.stringify(set.mock.calls)).not.toContain('X-Amz-');
    expectNoCounting();
  });

  it('opens the requested range for a 206', async () => {
    const { res, status } = response();

    await controller.content(
      'share123',
      'file1234',
      tokenFor(),
      request({ range: 'bytes=0-4' }),
      res,
    );

    expect(status).toHaveBeenCalledWith(206);
    expect(storage.openStream).toHaveBeenCalledWith('files/file1234', {
      start: 0,
      end: 4,
    });
    expectNoCounting();
  });

  it('serves a replayed token again without counting', async () => {
    const token = tokenFor();

    for (let i = 0; i < 2; i += 1) {
      const { res, status } = response();
      await controller.content('share123', 'file1234', token, request(), res);
      expect(status).toHaveBeenCalledWith(200);
    }

    expectNoCounting();
  });

  it('answers 304 for a matching ETag without opening the object', async () => {
    const { res, status } = response();

    await controller.content(
      'share123',
      'file1234',
      tokenFor(),
      request({ 'if-none-match': ETAG }),
      res,
    );

    expect(status).toHaveBeenCalledWith(304);
    expect(storage.openStream).not.toHaveBeenCalled();
  });

  it.each([
    ['If-None-Match', { 'if-none-match': ETAG }],
    ['Range', { range: 'bytes=0-4' }],
  ])(
    'answers 403 before 304 and 206 with a bad token (%s)',
    async (_l, headers) => {
      const { res, status } = response();

      await expect(
        controller.content(
          'share123',
          'file1234',
          'forged.token',
          request(headers),
          res,
        ),
      ).rejects.toBeInstanceOf(DownloadTokenInvalidException);

      expect(storage.stat).not.toHaveBeenCalled();
      expect(status).not.toHaveBeenCalled();
    },
  );

  it('rejects a token issued for another share', async () => {
    const { res } = response();

    await expect(
      controller.content(
        'share123',
        'file1234',
        tokenFor('other123'),
        request(),
        res,
      ),
    ).rejects.toBeInstanceOf(DownloadTokenInvalidException);
  });

  it('answers not found for a disabled share', async () => {
    repository.findByPublicId.mockResolvedValue({
      id: 'share-uuid',
      disabled: true,
    });
    const { res } = response();

    await expect(
      controller.content('share123', 'file1234', tokenFor(), request(), res),
    ).rejects.toBeInstanceOf(ShareNotFoundException);
  });

  it('lets a storage failure reach the filter', async () => {
    storage.stat.mockRejectedValue(new StorageUnavailableException());
    const { res } = response();

    await expect(
      controller.content('share123', 'file1234', tokenFor(), request(), res),
    ).rejects.toBeInstanceOf(StorageUnavailableException);
  });
});
