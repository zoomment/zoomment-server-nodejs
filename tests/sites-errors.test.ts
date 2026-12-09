import { describe, it, expect, vi } from 'vitest';
import Comment from '@/api/comments/model';
import { isPrivateIp, fetchSiteToken, UnsafeUrlError } from '@/services/metadata';
import { parseTrustProxy } from '@/app';
import { api, createUser } from './helpers';

describe('site verification SSRF protection', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '0.0.0.0',
    '100.64.0.1',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::a9fe:a9fe',
    '2002:7f00:1::'
  ])('treats %s as private', ip => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    'treats %s as public',
    ip => {
      expect(isPrivateIp(ip)).toBe(false);
    }
  );

  it.each([
    'http://127.0.0.1/',
    'http://localhost:9547/',
    'http://[::1]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://0x7f000001/'
  ])('fetchSiteToken refuses %s', async url => {
    await expect(fetchSiteToken(url)).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('POST /api/sites rejects private IP targets with 400', async () => {
    const { token } = await createUser('siteadder@example.com');
    for (const url of ['http://127.0.0.1:9547/', 'http://localhost/']) {
      const res = await api('post', '/api/sites', { token }).send({ url });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/not allowed/);
    }
  });

  it('POST /api/sites rejects non-http protocols', async () => {
    const { token } = await createUser('siteadder2@example.com');
    const res = await api('post', '/api/sites', { token }).send({
      url: 'ftp://example.com/'
    });
    expect(res.status).toBe(400);
  });

  it('DELETE /api/sites/:id invalid ObjectId -> 400', async () => {
    const { token } = await createUser('sitedel@example.com');
    const res = await api('delete', '/api/sites/bad-id', { token });
    expect(res.status).toBe(400);
  });
});

describe('error handling', () => {
  it('returns a generic message for 500s and logs the real error', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const spy = vi.spyOn(Comment, 'find').mockImplementation(() => {
      throw new Error('secret internal detail');
    });
    const res = await api('get', '/api/comments?pageId=x');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Internal server error' });
    expect(errSpy).toHaveBeenCalled();
    spy.mockRestore();
    errSpy.mockRestore();
  });

  it('malformed JSON -> 400 JSON', async () => {
    const res = await api('post', '/api/comments')
      .set('Content-Type', 'application/json')
      .send('{"bad json');
    expect(res.status).toBe(400);
    expect(typeof res.body.message).toBe('string');
  });

  it('unknown API route -> JSON 404', async () => {
    const res = await api('get', '/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Not found' });
  });

  it('health endpoint', async () => {
    const res = await api('get', '/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});

describe('parseTrustProxy', () => {
  it('parses values', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('loopback, 10.0.0.0/8')).toBe('loopback, 10.0.0.0/8');
  });
});
