import type { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  signDownloadToken,
  verifyDownloadToken,
} from '../../common/download-token.js';
import { DownloadTokenInvalidException } from '../../common/exceptions/files/download-token-invalid.exception.js';
import { FileInUseException } from '../../common/exceptions/files/file-in-use.exception.js';
import { FileNotFoundException } from '../../common/exceptions/files/file-not-found.exception.js';
import { FileNotReadyException } from '../../common/exceptions/files/file-not-ready.exception.js';
import type { StoredFileDescriptor } from '../../common/http/stored-file.response.js';
import { StorageUnavailableException } from '../../common/exceptions/storage/storage-unavailable.exception.js';
import { isLinkUsedUp } from '../../common/link-expiry.js';
import { parseDto } from '../../common/parse-dto.js';
import { isWellFormedLinkId } from '../../common/public-id.js';
import {
  FILE_DOWNLOAD_URL_TTL_SECONDS,
  FILE_UNKNOWN_MIME,
  FILES_STORAGE_QUOTA_BYTES,
} from '../../common/variables.global.js';
import type {
  ObjectByteRange,
  StorageService,
} from '../../storage/services/storage.service.js';
import { listFilesQuerySchema } from '../dto/in/list-files-query.dto.js';
import type { StoredFile } from '../entities/stored-file.entity.js';
import { isFileInUse } from '../file-usage.js';
import type { StoredFileRepository } from '../persistence/stored-file.repository.js';
import { FileDeletionService } from './file-deletion.service.js';

export interface FileEntry {
  file: StoredFile;
  inUse: boolean;
  expired: boolean;
}

export interface FileContent {
  descriptor: StoredFileDescriptor;
  openStream: (range?: ObjectByteRange) => Promise<Readable>;
}

export interface FilesOverview {
  files: FileEntry[];
  summary: {
    quotaUsedBytes: number;
    quotaLimitBytes: number;
    orphanBytes: number;
    storageUsedBytes: number | null;
  };
}

@Injectable()
export class FilesAdminService {
  private readonly downloadTokenSecret: string;

  constructor(
    @Inject('FilesRepository')
    private readonly repository: StoredFileRepository,
    @Inject('StorageService') private readonly storage: StorageService,
    private readonly deletion: FileDeletionService,
    config: ConfigService,
  ) {
    this.downloadTokenSecret = config.getOrThrow<string>(
      'DOWNLOAD_TOKEN_SECRET',
    );
  }

  async list(query: unknown): Promise<FilesOverview> {
    const { orphans } = parseDto(listFilesQuerySchema, query);
    const [files, quotaUsedBytes, storageUsedBytes] = await Promise.all([
      this.repository.findAllWithLink(),
      this.repository.sumCountedBytes(),
      this.readStorageUsedBytes(),
    ]);
    const now = new Date();
    const entries = files.map((file) => ({
      file,
      inUse: isFileInUse(file.link!),
      expired: isLinkUsedUp(file.link!, now),
    }));
    const orphanBytes = entries
      .filter(({ inUse, file }) => !inUse && file.status !== 'rejected')
      .reduce((total, { file }) => total + file.size, 0);
    return {
      files: orphans ? entries.filter(({ inUse }) => !inUse) : entries,
      summary: {
        quotaUsedBytes,
        quotaLimitBytes: FILES_STORAGE_QUOTA_BYTES,
        orphanBytes,
        storageUsedBytes,
      },
    };
  }

  async remove(publicId: string, userId: string): Promise<void> {
    const file = await this.find(publicId);
    if (isFileInUse(file.link!)) {
      throw new FileInUseException();
    }
    await this.deletion.erase(file, file.link!, {
      action: 'files.deleted',
      userId,
    });
  }

  async createDownloadUrl(publicId: string): Promise<string> {
    const file = await this.find(publicId);
    if (file.status !== 'ready') {
      throw new FileNotReadyException();
    }
    const token = signDownloadToken(
      {
        scope: 'file',
        fileId: file.publicId,
        expiresAt:
          Math.floor(Date.now() / 1000) + FILE_DOWNLOAD_URL_TTL_SECONDS,
      },
      this.downloadTokenSecret,
    );
    return `/api/files/${encodeURIComponent(file.publicId)}/content?token=${token}`;
  }

  async openContent(publicId: string, token: unknown): Promise<FileContent> {
    const authorized = verifyDownloadToken(
      token,
      this.downloadTokenSecret,
      { scope: 'file', fileId: publicId },
      new Date(),
    );
    if (!authorized) {
      throw new DownloadTokenInvalidException();
    }
    const file = await this.find(publicId);
    if (file.status !== 'ready') {
      throw new FileNotReadyException();
    }
    const { size, etag, lastModified } = await this.storage.stat(file.s3Key);
    return {
      descriptor: {
        size,
        etag,
        lastModified,
        mimeType: file.mime ?? FILE_UNKNOWN_MIME,
        filename: file.name,
      },
      openStream: (range) => this.storage.openStream(file.s3Key, range),
    };
  }

  private async find(publicId: string): Promise<StoredFile> {
    if (!isWellFormedLinkId(publicId)) {
      throw new FileNotFoundException();
    }
    const file = await this.repository.findByPublicIdWithLink(publicId);
    if (!file) {
      throw new FileNotFoundException();
    }
    return file;
  }

  private async readStorageUsedBytes(): Promise<number | null> {
    try {
      return (await this.storage.getUsage()).usedBytes;
    } catch (error) {
      if (error instanceof StorageUnavailableException) {
        return null;
      }
      throw error;
    }
  }
}
