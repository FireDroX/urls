import { S3Client } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import {
  S3_CHECKSUM_MODE,
  S3_DEFAULT_REGION,
} from '../common/variables.global.js';

export interface StorageSettings {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export function storageSettingsFrom(config: ConfigService): StorageSettings {
  const endpoint = config.get<string>('S3_ENDPOINT')!;
  return {
    endpoint,
    region: config.get<string>('S3_REGION') || S3_DEFAULT_REGION,
    bucket: config.get<string>('S3_BUCKET')!,
    accessKeyId: config.get<string>('S3_ACCESS_KEY')!,
    secretAccessKey: config.get<string>('S3_SECRET_KEY')!,
  };
}

export function s3ClientFor(settings: StorageSettings): S3Client {
  return new S3Client({
    endpoint: settings.endpoint,
    region: settings.region,
    forcePathStyle: true,
    requestChecksumCalculation: S3_CHECKSUM_MODE,
    responseChecksumValidation: S3_CHECKSUM_MODE,
    credentials: {
      accessKeyId: settings.accessKeyId,
      secretAccessKey: settings.secretAccessKey,
    },
  });
}
