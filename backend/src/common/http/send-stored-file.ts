import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Request, Response } from 'express';
import {
  planStoredFileResponse,
  type StoredFileDescriptor,
} from './stored-file.response.js';

export interface SendStoredFileOptions {
  file: StoredFileDescriptor;
  openStream: (range?: { start: number; end: number }) => Promise<Readable>;
  logStreamFailure: (reason: string) => void;
}

export async function sendStoredFile(
  req: Request,
  res: Response,
  options: SendStoredFileOptions,
): Promise<void> {
  const plan = planStoredFileResponse({
    requestHeaders: {
      range: req.get('range'),
      ifNoneMatch: req.get('if-none-match'),
      ifRange: req.get('if-range'),
    },
    file: options.file,
  });

  const headOnly =
    plan.status === 304 || plan.status === 416 || req.method === 'HEAD';
  const source = headOnly ? null : await options.openStream(plan.range);

  res.removeHeader('X-Frame-Options');
  res.status(plan.status).set(plan.headers);

  if (!source) {
    res.end();
    return;
  }

  try {
    await pipeline(source, res);
  } catch (error) {
    const { code, name } = error as { code?: string; name?: string };
    if (code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      options.logStreamFailure(code ?? name ?? 'unknown');
    }
    res.destroy();
  }
}
