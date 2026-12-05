import type { Readable } from 'node:stream';
import type { StoredFileDescriptor } from '../common/http/stored-file.response.js';
import { FILE_UNKNOWN_MIME } from '../common/variables.global.js';
import type {
  ObjectByteRange,
  StorageService,
} from '../storage/services/storage.service.js';
import type { StoredFile } from './entities/stored-file.entity.js';

export interface FileContent {
  descriptor: StoredFileDescriptor;
  openStream: (range?: ObjectByteRange) => Promise<Readable>;
}

export async function openStoredFileContent(
  storage: StorageService,
  file: StoredFile,
): Promise<FileContent> {
  const { size, etag, lastModified } = await storage.stat(file.s3Key);
  return {
    descriptor: {
      size,
      etag,
      lastModified,
      mimeType: file.mime ?? FILE_UNKNOWN_MIME,
      filename: file.name,
    },
    openStream: (range) => storage.openStream(file.s3Key, range),
  };
}
