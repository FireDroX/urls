import { create as contentDisposition } from 'content-disposition';
import {
  FILE_UNKNOWN_MIME,
  STORED_FILE_ALLOWED_MIME_TYPES,
  STORED_FILE_CACHE_CONTROL,
  STORED_FILE_CONTENT_SECURITY_POLICY,
} from '../variables.global.js';

export type ByteRange =
  | { type: 'none' }
  | { type: 'partial'; start: number; end: number }
  | { type: 'unsatisfiable' };

export interface StoredFileRequestHeaders {
  range?: string;
  ifNoneMatch?: string;
  ifRange?: string;
}

export interface StoredFileDescriptor {
  size: number;
  etag: string;
  lastModified: Date;
  mimeType: string;
  filename: string;
}

export interface StoredFileResponseOptions {
  requestHeaders: StoredFileRequestHeaders;
  file: StoredFileDescriptor;
}

export interface StoredFileResponsePlan {
  status: 200 | 206 | 304 | 416;
  headers: Record<string, string>;
  range?: { start: number; end: number };
}

const RANGE_PATTERN = /^(\d*)-(\d*)$/;

export function parseByteRange(
  header: string | undefined,
  size: number,
): ByteRange {
  if (!header?.startsWith('bytes=')) {
    return { type: 'none' };
  }
  const spec = header.slice('bytes='.length).trim();
  if (spec.includes(',')) {
    return { type: 'none' };
  }
  const match = RANGE_PATTERN.exec(spec);
  if (!match || (match[1] === '' && match[2] === '') || size === 0) {
    return { type: 'unsatisfiable' };
  }
  const [, first, last] = match;
  if (first === '') {
    const suffix = Number(last);
    if (suffix === 0) {
      return { type: 'unsatisfiable' };
    }
    return {
      type: 'partial',
      start: Math.max(size - suffix, 0),
      end: size - 1,
    };
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (start >= size || start > end) {
    return { type: 'unsatisfiable' };
  }
  return { type: 'partial', start, end };
}

function normalizeEtag(value: string): string {
  return value.trim().replace(/^W\//, '').replace(/^"|"$/g, '');
}

function quoteEtag(etag: string): string {
  return /^(W\/)?".*"$/.test(etag) ? etag : `"${etag}"`;
}

export function etagMatches(
  ifNoneMatch: string | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatch) {
    return false;
  }
  if (ifNoneMatch.trim() === '*') {
    return true;
  }
  const target = normalizeEtag(etag);
  return ifNoneMatch
    .split(',')
    .some((candidate) => normalizeEtag(candidate) === target);
}

function ifRangeAllowsRange(
  ifRange: string | undefined,
  etag: string,
  lastModified: Date,
): boolean {
  if (!ifRange) {
    return true;
  }
  const value = ifRange.trim();
  if (value.startsWith('"')) {
    return value === etag;
  }
  const date = Date.parse(value);
  return (
    !Number.isNaN(date) &&
    Math.floor(date / 1000) === Math.floor(lastModified.getTime() / 1000)
  );
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': STORED_FILE_CONTENT_SECURITY_POLICY,
  'Cache-Control': STORED_FILE_CACHE_CONTROL,
};

export function planStoredFileResponse(
  options: StoredFileResponseOptions,
): StoredFileResponsePlan {
  const { requestHeaders, file } = options;
  const contentType = STORED_FILE_ALLOWED_MIME_TYPES.includes(file.mimeType)
    ? file.mimeType
    : FILE_UNKNOWN_MIME;
  const etag = quoteEtag(file.etag);
  const lastModified = file.lastModified.toUTCString();

  if (etagMatches(requestHeaders.ifNoneMatch, etag)) {
    return {
      status: 304,
      headers: {
        ...SECURITY_HEADERS,
        ETag: etag,
        'Last-Modified': lastModified,
      },
    };
  }

  const range = ifRangeAllowsRange(
    requestHeaders.ifRange,
    etag,
    file.lastModified,
  )
    ? parseByteRange(requestHeaders.range, file.size)
    : ({ type: 'none' } as const);

  if (range.type === 'unsatisfiable') {
    return {
      status: 416,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Range': `bytes */${file.size}`,
      },
    };
  }

  const headers: Record<string, string> = {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Disposition': contentDisposition(file.filename, {
      type: 'attachment',
    }),
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Last-Modified': lastModified,
  };

  if (range.type === 'partial') {
    headers['Content-Length'] = String(range.end - range.start + 1);
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${file.size}`;
    return {
      status: 206,
      headers,
      range: { start: range.start, end: range.end },
    };
  }

  headers['Content-Length'] = String(file.size);
  return { status: 200, headers };
}
