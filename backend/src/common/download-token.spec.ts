import { describe, expect, it } from 'vitest';
import {
  signDownloadToken,
  verifyDownloadToken,
  type DownloadTarget,
} from './download-token.js';

const SECRET = 'a'.repeat(32);
const NOW = new Date('2026-12-05T10:00:00Z');
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const FILE_TARGET: DownloadTarget = { scope: 'file', fileId: 'abc12345' };
const SHARE_TARGET: DownloadTarget = {
  scope: 'share',
  fileId: 'abc12345',
  shareId: 'shr98765',
};

function tokenFor(
  target: DownloadTarget,
  expiresAt = NOW_SECONDS + 60,
): string {
  return signDownloadToken({ ...target, expiresAt }, SECRET);
}

describe('download token', () => {
  it('accepts a valid file token, and again within its lifetime', () => {
    const token = tokenFor(FILE_TARGET);

    expect(verifyDownloadToken(token, SECRET, FILE_TARGET, NOW)).toBe(true);
    expect(
      verifyDownloadToken(
        token,
        SECRET,
        FILE_TARGET,
        new Date(NOW.getTime() + 30_000),
      ),
    ).toBe(true);
  });

  it('accepts a valid share token', () => {
    expect(
      verifyDownloadToken(tokenFor(SHARE_TARGET), SECRET, SHARE_TARGET, NOW),
    ).toBe(true);
  });

  it('carries public ids only, in clear text claims', () => {
    const [payload] = tokenFor(SHARE_TARGET).split('.');

    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toEqual({
      s: 'share',
      f: 'abc12345',
      sh: 'shr98765',
      e: NOW_SECONDS + 60,
    });
  });

  it('rejects a tampered payload', () => {
    const [, signature] = tokenFor(FILE_TARGET).split('.');
    const forged = Buffer.from(
      JSON.stringify({ s: 'file', f: 'other000', e: NOW_SECONDS + 60 }),
    ).toString('base64url');

    expect(
      verifyDownloadToken(`${forged}.${signature}`, SECRET, FILE_TARGET, NOW),
    ).toBe(false);
  });

  it('rejects a tampered signature', () => {
    const [payload, signature] = tokenFor(FILE_TARGET).split('.');
    const flipped = `${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`;

    expect(
      verifyDownloadToken(`${payload}.${flipped}`, SECRET, FILE_TARGET, NOW),
    ).toBe(false);
    expect(
      verifyDownloadToken(
        `${payload}.${signature.slice(1)}`,
        SECRET,
        FILE_TARGET,
        NOW,
      ),
    ).toBe(false);
  });

  it('rejects a token signed with another secret', () => {
    expect(
      verifyDownloadToken(
        tokenFor(FILE_TARGET),
        'b'.repeat(32),
        FILE_TARGET,
        NOW,
      ),
    ).toBe(false);
  });

  it('rejects an expired token', () => {
    const token = tokenFor(FILE_TARGET, NOW_SECONDS);

    expect(verifyDownloadToken(token, SECRET, FILE_TARGET, NOW)).toBe(false);
  });

  it('rejects a token issued for another file', () => {
    expect(
      verifyDownloadToken(
        tokenFor(FILE_TARGET),
        SECRET,
        { scope: 'file', fileId: 'other000' },
        NOW,
      ),
    ).toBe(false);
  });

  it('rejects a share token on a file route and the reverse', () => {
    expect(
      verifyDownloadToken(tokenFor(SHARE_TARGET), SECRET, FILE_TARGET, NOW),
    ).toBe(false);
    expect(
      verifyDownloadToken(tokenFor(FILE_TARGET), SECRET, SHARE_TARGET, NOW),
    ).toBe(false);
  });

  it('rejects a share token for another share', () => {
    expect(
      verifyDownloadToken(
        tokenFor(SHARE_TARGET),
        SECRET,
        { ...SHARE_TARGET, shareId: 'other000' },
        NOW,
      ),
    ).toBe(false);
  });

  it.each([
    undefined,
    null,
    42,
    ['a.b'],
    { token: 'a.b' },
    '',
    'nodot',
    'a.b.c',
    'a b.c',
    `${'a'.repeat(600)}.sig`,
  ])('rejects the malformed value %j', (value) => {
    expect(verifyDownloadToken(value, SECRET, FILE_TARGET, NOW)).toBe(false);
  });
});
