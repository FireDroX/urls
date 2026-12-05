import { Catch, HttpStatus } from '@nestjs/common';
import { FileContentExceptionFilter } from '../../files/filter/file-content.exception.filter.js';

@Catch()
export class ShareContentExceptionFilter extends FileContentExceptionFilter {
  protected override readonly statusByException: Record<string, number> = {
    DownloadTokenInvalidException: HttpStatus.FORBIDDEN,
    ShareNotFoundException: HttpStatus.NOT_FOUND,
    StoredObjectNotFoundException: HttpStatus.NOT_FOUND,
  };
}
