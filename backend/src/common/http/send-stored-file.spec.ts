import { Readable, Writable } from 'node:stream';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { sendStoredFile } from './send-stored-file.js';

const FILE = {
  size: 5,
  etag: 'abc',
  lastModified: new Date('2026-01-01T00:00:00Z'),
  mimeType: 'text/plain',
  filename: 'a.txt',
};

function request(
  headers: Record<string, string> = {},
  method = 'GET',
): Request {
  return {
    method,
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

function response() {
  const chunks: string[] = [];
  const res = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk.toString());
      done();
    },
  }) as Writable & Record<string, unknown>;
  const removeHeader = vi.fn();
  const set = vi.fn(() => res);
  const status = vi.fn(() => res);
  Object.assign(res, { removeHeader, set, status });
  const destroy = vi.spyOn(res, 'destroy');
  return {
    res: res as unknown as Response,
    chunks,
    destroy,
    removeHeader,
    set,
    status,
  };
}

function options(openStream: () => Promise<Readable>) {
  return { file: FILE, openStream, logStreamFailure: vi.fn() };
}

describe('sendStoredFile', () => {
  it('streams the full file with a 200', async () => {
    const { res, chunks, status, removeHeader } = response();
    const openStream = vi.fn().mockResolvedValue(Readable.from(['hello']));

    await sendStoredFile(request(), res, options(openStream));

    expect(openStream).toHaveBeenCalledWith(undefined);
    expect(status).toHaveBeenCalledWith(200);
    expect(removeHeader).toHaveBeenCalledWith('X-Frame-Options');
    expect(chunks.join('')).toBe('hello');
  });

  it('opens the requested range for a 206', async () => {
    const { res, status } = response();
    const openStream = vi.fn().mockResolvedValue(Readable.from(['el']));

    await sendStoredFile(
      request({ range: 'bytes=1-2' }),
      res,
      options(openStream),
    );

    expect(openStream).toHaveBeenCalledWith({ start: 1, end: 2 });
    expect(status).toHaveBeenCalledWith(206);
  });

  it('writes nothing when the stream cannot be opened', async () => {
    const { res, status, set } = response();
    const failure = new Error('storage down');

    await expect(
      sendStoredFile(
        request(),
        res,
        options(() => Promise.reject(failure)),
      ),
    ).rejects.toBe(failure);

    expect(status).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it.each([
    ['304', { 'if-none-match': '"abc"' }, 'GET'],
    ['416', { range: 'bytes=99-' }, 'GET'],
    ['HEAD', {}, 'HEAD'],
  ])('never opens a stream for %s', async (_label, headers, method) => {
    const { res, status } = response();
    const openStream = vi.fn();

    await sendStoredFile(request(headers, method), res, options(openStream));

    expect(openStream).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalled();
  });

  it('destroys the response and logs the reason, not the key, on a stream error', async () => {
    const { res, destroy } = response();
    const source = new Readable({
      read() {
        this.destroy(
          Object.assign(new Error('files/secret-key'), { code: 'ECONNRESET' }),
        );
      },
    });
    const sending = options(() => Promise.resolve(source));

    await sendStoredFile(request(), res, sending);

    expect(destroy).toHaveBeenCalled();
    expect(sending.logStreamFailure).toHaveBeenCalledWith('ECONNRESET');
  });

  it('does not log a client disconnection', async () => {
    const { res, destroy } = response();
    const source = new Readable({ read() {} });
    const sending = options(() => Promise.resolve(source));

    const sent = sendStoredFile(request(), res, sending);
    await new Promise((resolve) => setImmediate(resolve));
    res.destroy();
    await sent;

    expect(destroy).toHaveBeenCalled();
    expect(sending.logStreamFailure).not.toHaveBeenCalled();
  });
});
