import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter.js';

const STORAGE_UNAVAILABLE_MESSAGE = 'Storage unavailable';

const STATUS_BY_EXCEPTION: Record<string, number> = {
  DownloadTokenInvalidException: HttpStatus.FORBIDDEN,
  FileNotFoundException: HttpStatus.NOT_FOUND,
  StoredObjectNotFoundException: HttpStatus.NOT_FOUND,
  FileNotReadyException: HttpStatus.CONFLICT,
};

@Catch()
export class FileContentExceptionFilter implements ExceptionFilter {
  protected readonly statusByException = STATUS_BY_EXCEPTION;

  catch(exception: Error, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) {
      response.destroy();
      return;
    }
    if (exception.name === 'StorageUnavailableException') {
      HttpExceptionFilter.send(
        response,
        HttpStatus.BAD_GATEWAY,
        STORAGE_UNAVAILABLE_MESSAGE,
      );
      return;
    }
    const status = this.statusByException[exception.name];
    if (status === undefined) {
      HttpExceptionFilter.respond(exception, response);
      return;
    }
    HttpExceptionFilter.send(response, status, exception.message);
  }
}
