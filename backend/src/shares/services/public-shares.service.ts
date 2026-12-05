import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  signDownloadToken,
  verifyDownloadToken,
} from '../../common/download-token.js';
import { DownloadTokenInvalidException } from '../../common/exceptions/files/download-token-invalid.exception.js';
import { InvalidTurnstileTokenException } from '../../common/exceptions/auth/invalid-turnstile-token.exception.js';
import { ShareExpiredException } from '../../common/exceptions/shares/share-expired.exception.js';
import { ShareNotFoundException } from '../../common/exceptions/shares/share-not-found.exception.js';
import { parseDto } from '../../common/parse-dto.js';
import { isLinkUsedUp } from '../../common/link-expiry.js';
import { isWellFormedLinkId } from '../../common/public-id.js';
import { SHARE_DOWNLOAD_URL_TTL_SECONDS } from '../../common/variables.global.js';
import type { Visitor } from '../../common/visitor.js';
import { EventsService } from '../../events/services/events.service.js';
import type { StoredFile } from '../../files/entities/stored-file.entity.js';
import {
  openStoredFileContent,
  type FileContent,
} from '../../files/stored-file-content.js';
import { FilesService } from '../../files/services/files.service.js';
import type { Link } from '../../links/entities/link.entity.js';
import { TurnstileService } from '../../security/services/turnstile.service.js';
import type { StorageService } from '../../storage/services/storage.service.js';
import { downloadShareFileSchema } from '../dto/in/download-share-file.dto.js';
import type { ShareRepository } from '../persistence/share.repository.js';
import { withFiles, type ShareWithFiles } from './shares.service.js';

@Injectable()
export class PublicSharesService {
  private readonly downloadTokenSecret: string;

  constructor(
    @Inject('SharesRepository')
    private readonly repository: ShareRepository,
    private readonly files: FilesService,
    private readonly events: EventsService,
    private readonly turnstile: TurnstileService,
    @Inject('StorageService')
    private readonly storage: StorageService,
    config: ConfigService,
  ) {
    this.downloadTokenSecret = config.getOrThrow<string>(
      'DOWNLOAD_TOKEN_SECRET',
    );
  }

  async view(publicId: string, visitor: Visitor): Promise<ShareWithFiles> {
    const { share, files } = await this.findAvailable(publicId, new Date());
    void this.events.recordView(share.id, visitor);
    return withFiles(share, files);
  }

  async download(
    publicId: string,
    filePublicId: string,
    input: unknown,
    visitor: Visitor,
  ): Promise<string> {
    const { turnstileToken } = parseDto(downloadShareFileSchema, input);
    if (!(await this.turnstile.verify(turnstileToken, visitor.ip))) {
      throw new InvalidTurnstileTokenException();
    }
    const now = new Date();
    const { share, files } = await this.findAvailable(publicId, now);
    const file = files.find((candidate) => candidate.publicId === filePublicId);
    if (!file) {
      throw new ShareNotFoundException();
    }
    if (!(await this.repository.incrementDownloadCount(share.id, now))) {
      throw new ShareExpiredException();
    }
    void this.events.recordDownload(share.id, visitor);
    const token = signDownloadToken(
      {
        scope: 'share',
        fileId: file.publicId,
        shareId: share.publicId,
        expiresAt:
          Math.floor(now.getTime() / 1000) + SHARE_DOWNLOAD_URL_TTL_SECONDS,
      },
      this.downloadTokenSecret,
    );
    return `/api/public/shares/${encodeURIComponent(share.publicId)}/files/${encodeURIComponent(file.publicId)}/content?token=${token}`;
  }

  async openContent(
    publicId: string,
    filePublicId: string,
    token: unknown,
  ): Promise<FileContent> {
    const authorized = verifyDownloadToken(
      token,
      this.downloadTokenSecret,
      { scope: 'share', fileId: filePublicId, shareId: publicId },
      new Date(),
    );
    if (!authorized) {
      throw new DownloadTokenInvalidException();
    }
    const share = await this.repository.findByPublicId(publicId);
    if (!share || share.disabled) {
      throw new ShareNotFoundException();
    }
    const file = await this.files.findInLink(share.id, filePublicId);
    if (!file || file.status !== 'ready') {
      throw new ShareNotFoundException();
    }
    return openStoredFileContent(this.storage, file);
  }

  private async findAvailable(
    publicId: string,
    now: Date,
  ): Promise<{ share: Link; files: StoredFile[] }> {
    if (!isWellFormedLinkId(publicId)) {
      throw new ShareNotFoundException();
    }
    const share = await this.repository.findByPublicId(publicId);
    if (!share || share.disabled) {
      throw new ShareNotFoundException();
    }
    const files = (await this.files.listForLink(share.id)).filter(
      (file) => file.status === 'ready',
    );
    if (files.length === 0) {
      throw new ShareNotFoundException();
    }
    if (isLinkUsedUp(share, now)) {
      throw new ShareExpiredException();
    }
    return { share, files };
  }
}
