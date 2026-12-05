export class DownloadTokenInvalidException extends Error {
  constructor() {
    super('Invalid download token');
    this.name = 'DownloadTokenInvalidException';
  }
}
