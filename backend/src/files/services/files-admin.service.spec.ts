import type { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  signDownloadToken,
  verifyDownloadToken,
} from '../../common/download-token.js';
import { DownloadTokenInvalidException } from '../../common/exceptions/files/download-token-invalid.exception.js';
import { FileInUseException } from '../../common/exceptions/files/file-in-use.exception.js';
import { FileNotFoundException } from '../../common/exceptions/files/file-not-found.exception.js';
import { FileNotReadyException } from '../../common/exceptions/files/file-not-ready.exception.js';
import { StoredObjectNotFoundException } from '../../common/exceptions/storage/stored-object-not-found.exception.js';
import { StorageUnavailableException } from '../../common/exceptions/storage/storage-unavailable.exception.js';
import { ValidationException } from '../../common/exceptions/validation.exception.js';
import {
  FILE_DOWNLOAD_URL_TTL_SECONDS,
  FILES_STORAGE_QUOTA_BYTES,
} from '../../common/variables.global.js';
import type { Link } from '../../links/entities/link.entity.js';
import type { StorageService } from '../../storage/services/storage.service.js';
import type { StoredFile } from '../entities/stored-file.entity.js';
import type { StoredFileRepository } from '../persistence/stored-file.repository.js';
import type { FileDeletionService } from './file-deletion.service.js';
import { FilesAdminService } from './files-admin.service.js';

const USER_ID = 'user-1';
const SECRET = 's'.repeat(32);

function tokenOf(url: string): string {
  return new URL(url, 'http://localhost').searchParams.get('token') ?? '';
}

function buildLink(overrides: Partial<Link> = {}): Link {
  return {
    type: 'share',
    publicId: 'share123',
    disabled: false,
    expiresAt: null,
    maxDownloads: null,
    downloadCount: 0,
    deletedAt: null,
    ...overrides,
  } as Link;
}

function buildFile(
  publicId: string,
  link: Link,
  overrides: Partial<StoredFile> = {},
): StoredFile {
  return {
    id: `${publicId}-uuid`,
    publicId,
    s3Key: `files/${publicId}`,
    name: `${publicId}.bin`,
    size: 100,
    mime: null,
    status: 'ready',
    createdAt: new Date('2026-11-01T00:00:00Z'),
    completedAt: null,
    link,
    ...overrides,
  } as StoredFile;
}

describe('FilesAdminService', () => {
  let repository: {
    findAllWithLink: ReturnType<typeof vi.fn>;
    findByPublicIdWithLink: ReturnType<typeof vi.fn>;
    sumCountedBytes: ReturnType<typeof vi.fn>;
    softDelete: ReturnType<typeof vi.fn>;
    transition: ReturnType<typeof vi.fn>;
  };
  let storage: {
    getUsage: ReturnType<typeof vi.fn>;
    getPresignedDownloadUrl: ReturnType<typeof vi.fn>;
    stat: ReturnType<typeof vi.fn>;
    openStream: ReturnType<typeof vi.fn>;
  };
  let deletion: { erase: ReturnType<typeof vi.fn> };
  let service: FilesAdminService;

  beforeEach(() => {
    repository = {
      findAllWithLink: vi.fn().mockResolvedValue([]),
      findByPublicIdWithLink: vi.fn().mockResolvedValue(null),
      sumCountedBytes: vi.fn().mockResolvedValue(0),
      softDelete: vi.fn(),
      transition: vi.fn(),
    };
    storage = {
      getUsage: vi.fn().mockResolvedValue({ usedBytes: 5, quotaBytes: 10 }),
      getPresignedDownloadUrl: vi.fn().mockResolvedValue('https://signed'),
      stat: vi.fn(),
      openStream: vi.fn(),
    };
    deletion = { erase: vi.fn().mockResolvedValue(undefined) };
    service = new FilesAdminService(
      repository as unknown as StoredFileRepository,
      storage as unknown as StorageService,
      deletion as unknown as FileDeletionService,
      { getOrThrow: () => SECRET } as unknown as ConfigService,
    );
  });

  describe('list', () => {
    const past = new Date('2020-01-01T00:00:00Z');

    beforeEach(() => {
      repository.findAllWithLink.mockResolvedValue([
        buildFile('active', buildLink()),
        buildFile('disabled', buildLink({ disabled: true })),
        buildFile('expired', buildLink({ expiresAt: past })),
        buildFile('deleted', buildLink({ deletedAt: new Date() })),
        buildFile('dropped', buildLink({ type: 'drop' }), { size: 50 }),
        buildFile(
          'droppedGone',
          buildLink({ type: 'drop', deletedAt: new Date() }),
          { size: 20 },
        ),
        buildFile('rejected', buildLink({ deletedAt: new Date() }), {
          status: 'rejected',
          size: 7,
        }),
      ]);
    });

    it('flags files in use for every link state', async () => {
      const { files } = await service.list({});

      const byId = Object.fromEntries(
        files.map((entry) => [entry.file.publicId, entry]),
      );
      expect(
        Object.fromEntries(
          Object.entries(byId).map(([id, entry]) => [id, entry.inUse]),
        ),
      ).toEqual({
        active: true,
        disabled: true,
        expired: true,
        deleted: false,
        dropped: true,
        droppedGone: false,
        rejected: false,
      });
      expect(byId.expired.expired).toBe(true);
      expect(byId.active.expired).toBe(false);
    });

    it('keeps only orphans with orphans=true and leaves the summary unchanged', async () => {
      const all = await service.list({});
      const orphans = await service.list({ orphans: 'true' });

      expect(orphans.files.map(({ file }) => file.publicId)).toEqual([
        'deleted',
        'droppedGone',
        'rejected',
      ]);
      expect(orphans.summary).toEqual(all.summary);
    });

    it('builds the summary, ignoring rejected orphans in orphanBytes', async () => {
      repository.sumCountedBytes.mockResolvedValue(450);

      const { summary } = await service.list({});

      expect(summary).toEqual({
        quotaUsedBytes: 450,
        quotaLimitBytes: FILES_STORAGE_QUOTA_BYTES,
        orphanBytes: 120,
        storageUsedBytes: 5,
      });
    });

    it('answers with a null storage usage when RustFS is unreachable', async () => {
      storage.getUsage.mockRejectedValue(new StorageUnavailableException());

      const { files, summary } = await service.list({});

      expect(summary.storageUsedBytes).toBeNull();
      expect(files).toHaveLength(7);
    });

    it('keeps a null usage from the storage as null', async () => {
      storage.getUsage.mockResolvedValue({ usedBytes: null, quotaBytes: null });

      expect((await service.list({})).summary.storageUsedBytes).toBeNull();
    });

    it('rethrows other storage errors', async () => {
      storage.getUsage.mockRejectedValue(new Error('boom'));

      await expect(service.list({})).rejects.toThrow('boom');
    });

    it.each([{ orphans: 'false' }, { orphans: '' }, { other: '1' }])(
      'rejects the query %j with a validation error',
      async (query) => {
        await expect(service.list(query)).rejects.toBeInstanceOf(
          ValidationException,
        );
        expect(repository.findAllWithLink).not.toHaveBeenCalled();
      },
    );
  });

  describe('remove', () => {
    it.each(['bad id!', 'x'.repeat(100)])(
      'answers 404 for the malformed id %s without querying',
      async (id) => {
        await expect(service.remove(id, USER_ID)).rejects.toBeInstanceOf(
          FileNotFoundException,
        );
        expect(repository.findByPublicIdWithLink).not.toHaveBeenCalled();
      },
    );

    it('answers 404 for an unknown or already deleted file', async () => {
      await expect(service.remove('file1234', USER_ID)).rejects.toBeInstanceOf(
        FileNotFoundException,
      );
      expect(deletion.erase).not.toHaveBeenCalled();
    });

    it.each([
      ['active', buildLink()],
      ['disabled', buildLink({ disabled: true })],
      ['expired', buildLink({ expiresAt: new Date('2020-01-01') })],
      ['open drop', buildLink({ type: 'drop' })],
      ['disabled drop', buildLink({ type: 'drop', disabled: true })],
      [
        'expired drop',
        buildLink({ type: 'drop', expiresAt: new Date('2020-01-01') }),
      ],
    ])('answers 409 for a file of an %s link', async (_label, link) => {
      repository.findByPublicIdWithLink.mockResolvedValue(
        buildFile('file1234', link),
      );

      await expect(service.remove('file1234', USER_ID)).rejects.toBeInstanceOf(
        FileInUseException,
      );
      expect(deletion.erase).not.toHaveBeenCalled();
    });

    it.each([
      ['deleted share', buildLink({ deletedAt: new Date() })],
      ['deleted drop', buildLink({ type: 'drop', deletedAt: new Date() })],
    ])('erases an orphan of a %s', async (_label, link) => {
      const file = buildFile('file1234', link);
      repository.findByPublicIdWithLink.mockResolvedValue(file);

      await service.remove('file1234', USER_ID);

      expect(deletion.erase).toHaveBeenCalledWith(file, link, {
        action: 'files.deleted',
        userId: USER_ID,
      });
    });

    it('propagates a storage failure', async () => {
      repository.findByPublicIdWithLink.mockResolvedValue(
        buildFile(
          'file1234',
          buildLink({ type: 'drop', deletedAt: new Date() }),
        ),
      );
      deletion.erase.mockRejectedValue(new StorageUnavailableException());

      await expect(service.remove('file1234', USER_ID)).rejects.toBeInstanceOf(
        StorageUnavailableException,
      );
    });
  });

  describe('createDownloadUrl', () => {
    it('returns a relative content URL with a signed token and no storage call', async () => {
      repository.findByPublicIdWithLink.mockResolvedValue(
        buildFile('file1234', buildLink()),
      );

      const url = await service.createDownloadUrl('file1234');

      expect(url).toMatch(
        /^\/api\/files\/file1234\/content\?token=[\w-]+\.[\w-]+$/,
      );
      expect(url).not.toContain('X-Amz-');
      expect(storage.getPresignedDownloadUrl).not.toHaveBeenCalled();
      expect(storage.stat).not.toHaveBeenCalled();
    });

    it('issues a token valid for its lifetime, bound to the file', async () => {
      repository.findByPublicIdWithLink.mockResolvedValue(
        buildFile('file1234', buildLink()),
      );

      const token = tokenOf(await service.createDownloadUrl('file1234'));
      const target = { scope: 'file', fileId: 'file1234' } as const;
      const now = Date.now();

      expect(verifyDownloadToken(token, SECRET, target, new Date(now))).toBe(
        true,
      );
      expect(
        verifyDownloadToken(
          token,
          SECRET,
          target,
          new Date(now + (FILE_DOWNLOAD_URL_TTL_SECONDS + 1) * 1000),
        ),
      ).toBe(false);
    });

    it.each(['uploading', 'verifying', 'rejected'] as const)(
      'answers 409 for a %s file',
      async (status) => {
        repository.findByPublicIdWithLink.mockResolvedValue(
          buildFile('file1234', buildLink(), { status }),
        );

        await expect(
          service.createDownloadUrl('file1234'),
        ).rejects.toBeInstanceOf(FileNotReadyException);
      },
    );

    it('answers 404 for a malformed or unknown id', async () => {
      await expect(service.createDownloadUrl('bad id!')).rejects.toBeInstanceOf(
        FileNotFoundException,
      );
      await expect(
        service.createDownloadUrl('file1234'),
      ).rejects.toBeInstanceOf(FileNotFoundException);
    });

    it('writes nothing', async () => {
      repository.findByPublicIdWithLink.mockResolvedValue(
        buildFile('file1234', buildLink()),
      );

      await service.createDownloadUrl('file1234');

      expect(repository.softDelete).not.toHaveBeenCalled();
      expect(repository.transition).not.toHaveBeenCalled();
      expect(deletion.erase).not.toHaveBeenCalled();
    });
  });

  describe('openContent', () => {
    function validToken(
      scope: 'file' | 'share' = 'file',
      fileId = 'file1234',
      expiresAt = Math.floor(Date.now() / 1000) + 60,
    ): string {
      return signDownloadToken(
        {
          scope,
          fileId,
          shareId: scope === 'share' ? 'share123' : undefined,
          expiresAt,
        },
        SECRET,
      );
    }

    beforeEach(() => {
      repository.findByPublicIdWithLink.mockResolvedValue(
        buildFile('file1234', buildLink(), { mime: 'application/pdf' }),
      );
      storage.stat.mockResolvedValue({
        size: 100,
        etag: '"e"',
        lastModified: new Date('2026-11-01T00:00:00Z'),
      });
    });

    it('describes the file and opens ranges on its S3 key', async () => {
      const content = await service.openContent('file1234', validToken());

      expect(content.descriptor).toEqual({
        size: 100,
        etag: '"e"',
        lastModified: new Date('2026-11-01T00:00:00Z'),
        mimeType: 'application/pdf',
        filename: 'file1234.bin',
      });
      await content.openStream({ start: 0, end: 9 });
      expect(storage.stat).toHaveBeenCalledWith('files/file1234');
      expect(storage.openStream).toHaveBeenCalledWith('files/file1234', {
        start: 0,
        end: 9,
      });
    });

    it('serves an unknown MIME as an octet-stream', async () => {
      repository.findByPublicIdWithLink.mockResolvedValue(
        buildFile('file1234', buildLink()),
      );

      const content = await service.openContent('file1234', validToken());

      expect(content.descriptor.mimeType).toBe('application/octet-stream');
    });

    it.each([
      ['missing', undefined],
      ['forged', 'abc.def'],
      ['expired', validToken('file', 'file1234', 1)],
      ['issued for another file', validToken('file', 'other123')],
      ['of share scope', validToken('share')],
    ])('answers 403 before any read for a %s token', async (_label, token) => {
      await expect(
        service.openContent('file1234', token),
      ).rejects.toBeInstanceOf(DownloadTokenInvalidException);
      expect(repository.findByPublicIdWithLink).not.toHaveBeenCalled();
      expect(storage.stat).not.toHaveBeenCalled();
    });

    it('answers 404 for an unknown or deleted file', async () => {
      repository.findByPublicIdWithLink.mockResolvedValue(null);

      await expect(
        service.openContent('file1234', validToken()),
      ).rejects.toBeInstanceOf(FileNotFoundException);
    });

    it('answers 409 for a file that is not ready', async () => {
      repository.findByPublicIdWithLink.mockResolvedValue(
        buildFile('file1234', buildLink(), { status: 'verifying' }),
      );

      await expect(
        service.openContent('file1234', validToken()),
      ).rejects.toBeInstanceOf(FileNotReadyException);
      expect(storage.stat).not.toHaveBeenCalled();
    });

    it('answers 404 when the object is absent from the storage', async () => {
      storage.stat.mockRejectedValue(new StoredObjectNotFoundException());

      await expect(
        service.openContent('file1234', validToken()),
      ).rejects.toBeInstanceOf(StoredObjectNotFoundException);
    });

    it('lets an unreachable storage through', async () => {
      storage.stat.mockRejectedValue(new StorageUnavailableException());

      await expect(
        service.openContent('file1234', validToken()),
      ).rejects.toBeInstanceOf(StorageUnavailableException);
    });
  });
});
