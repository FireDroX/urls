export class StoredObjectNotFoundException extends Error {
  constructor() {
    super('File not found');
    this.name = 'StoredObjectNotFoundException';
  }
}
