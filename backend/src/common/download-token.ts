import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  DOWNLOAD_TOKEN_MAX_LENGTH,
  DOWNLOAD_TOKEN_SCOPES,
} from './variables.global.js';

export type DownloadTokenScope = (typeof DOWNLOAD_TOKEN_SCOPES)[number];

export interface DownloadTarget {
  scope: DownloadTokenScope;
  fileId: string;
  shareId?: string;
}

export interface DownloadTokenClaims extends DownloadTarget {
  expiresAt: number;
}

interface TokenPayload {
  s: DownloadTokenScope;
  f: string;
  sh?: string;
  e: number;
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function sign(payloadPart: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(payloadPart).digest();
}

export function signDownloadToken(
  claims: DownloadTokenClaims,
  secret: string,
): string {
  const payload: TokenPayload = {
    s: claims.scope,
    f: claims.fileId,
    ...(claims.shareId === undefined ? {} : { sh: claims.shareId }),
    e: claims.expiresAt,
  };
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString(
    'base64url',
  );
  return `${payloadPart}.${sign(payloadPart, secret).toString('base64url')}`;
}

function readPayload(payloadPart: string): TokenPayload | null {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(payloadPart, 'base64url').toString('utf8'),
    );
    if (typeof payload !== 'object' || payload === null) {
      return null;
    }
    const { s, f, sh, e } = payload as Record<string, unknown>;
    const validShare = sh === undefined || typeof sh === 'string';
    if (
      !DOWNLOAD_TOKEN_SCOPES.includes(s as DownloadTokenScope) ||
      typeof f !== 'string' ||
      !validShare ||
      typeof e !== 'number'
    ) {
      return null;
    }
    return payload as TokenPayload;
  } catch {
    return null;
  }
}

export function verifyDownloadToken(
  token: unknown,
  secret: string,
  expected: DownloadTarget,
  now: Date,
): boolean {
  if (
    typeof token !== 'string' ||
    token.length > DOWNLOAD_TOKEN_MAX_LENGTH ||
    !TOKEN_PATTERN.test(token)
  ) {
    return false;
  }
  const [payloadPart, signaturePart] = token.split('.');
  const given = Buffer.from(signaturePart, 'base64url');
  const actual = sign(payloadPart, secret);
  if (given.length !== actual.length || !timingSafeEqual(given, actual)) {
    return false;
  }
  const payload = readPayload(payloadPart);
  return (
    payload !== null &&
    payload.s === expected.scope &&
    payload.f === expected.fileId &&
    payload.sh === expected.shareId &&
    payload.e * 1000 > now.getTime()
  );
}
