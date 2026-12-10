import { describe, it, expect, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import * as mailer from '@/services/mailer';
import User from '@/api/users/model';
import Comment from '@/api/comments/model';
import LoginCode from '@/api/auth/model';
import { CodeSend } from '@/api/auth/throttle';
import { signUserToken } from '@/services/express';
import {
  api,
  createUser,
  createScopedUser,
  createSite,
  guestComment,
  nextIp
} from './helpers';

const PAGE_URL = 'https://blog.example.com/post?x=1';
const DOMAIN = 'blog.example.com';

/** Requests a code and returns it, captured from the mailer mock */
const requestCode = async (email: string, pageUrl = PAGE_URL) => {
  const res = await api('post', '/api/auth/code').send({ email, pageUrl });
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ message: 'Code sent' });
  const calls = vi.mocked(mailer.sendLoginCode).mock.calls;
  const [to, code, domain] = calls[calls.length - 1];
  expect(to).toBe(email);
  expect(domain).toBe(new URL(pageUrl).hostname);
  expect(code).toMatch(/^\d{6}$/);
  return code;
};

const verify = (email: string, code: string, pageUrl = PAGE_URL) =>
  api('post', '/api/auth/verify').send({ email, code, pageUrl });

/** A 6-digit code that differs from `code` */
const wrongCode = (code: string) => (code === '000000' ? '111111' : '000000');

describe('POST /api/auth/code', () => {
  it('sends a 6-digit code for the page domain', async () => {
    await requestCode('new@example.com');
    const doc = await LoginCode.findOne({ email: 'new@example.com' });
    expect(doc?.domain).toBe(DOMAIN);
    expect(doc?.purpose).toBe('login');
    expect(doc?.codeHash).toMatch(/^[a-f\d]{64}$/);
  });

  it('gives the same response for unknown and known emails', async () => {
    await createUser('known@example.com');
    const known = await api('post', '/api/auth/code').send({
      email: 'known@example.com',
      pageUrl: PAGE_URL
    });
    const unknown = await api('post', '/api/auth/code').send({
      email: 'unknown@example.com',
      pageUrl: PAGE_URL
    });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.body).toEqual(unknown.body);
    // No user is created before the code is verified
    expect(await User.exists({ email: 'unknown@example.com' })).toBeNull();
  });

  it.each([
    'javascript:alert(1)',
    'ftp://example.com/',
    'not a url',
    'data:text/html,hi'
  ])('rejects non-http pageUrl %s', async pageUrl => {
    const res = await api('post', '/api/auth/code').send({
      email: 'a@example.com',
      pageUrl
    });
    expect(res.status).toBe(400);
    expect(mailer.sendLoginCode).not.toHaveBeenCalled();
  });

  it('requires a valid email and pageUrl', async () => {
    const res = await api('post', '/api/auth/code').send({ email: 'bad' });
    expect(res.status).toBe(400);
  });

  it('issuing a new code replaces the old one', async () => {
    const first = await requestCode('replace@example.com');
    const second = await requestCode('replace@example.com');
    expect(await LoginCode.countDocuments({ email: 'replace@example.com' })).toBe(1);
    if (first !== second) {
      expect((await verify('replace@example.com', first)).status).toBe(400);
    }
    expect((await verify('replace@example.com', second)).status).toBe(200);
  });

  it('limits codes per email to 3 per 10 minutes (across domains)', async () => {
    await requestCode('limited@example.com');
    await requestCode('limited@example.com', 'https://other.example.com/');
    await requestCode('limited@example.com');
    const res = await api('post', '/api/auth/code').send({
      email: 'limited@example.com',
      pageUrl: PAGE_URL
    });
    expect(res.status).toBe(429);
    expect(mailer.sendLoginCode).toHaveBeenCalledTimes(3);
  });

  it('limits codes per email to 10 per day, even after codes expire', async () => {
    const hour = 60 * 60 * 1000;
    // 10 sends spread over the last 20 hours (none in the last 10 minutes), code long expired
    await CodeSend.create({
      email: 'daily@example.com',
      sentAt: Array.from(
        { length: 10 },
        (_, i) => new Date(Date.now() - (i + 1) * 2 * hour)
      ),
      purgeAt: new Date(Date.now() + 4 * hour)
    });
    const res = await api('post', '/api/auth/code').send({
      email: 'daily@example.com',
      pageUrl: PAGE_URL
    });
    expect(res.status).toBe(429);
    expect(mailer.sendLoginCode).not.toHaveBeenCalled();
  });

  it('counts sends per address regardless of letter case', async () => {
    for (const email of ['case@example.com', 'Case@example.com', 'CASE@EXAMPLE.COM']) {
      const res = await api('post', '/api/auth/code').send({ email, pageUrl: PAGE_URL });
      expect(res.status).toBe(200);
    }
    const res = await api('post', '/api/auth/code').send({
      email: 'cAsE@example.com',
      pageUrl: PAGE_URL
    });
    expect(res.status).toBe(429);
    expect(
      vi.mocked(mailer.sendLoginCode).mock.calls.every(c => c[0] === 'case@example.com')
    ).toBe(true);
  });

  it('holds the per-email limit under concurrent requests', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        api('post', '/api/auth/code').send({
          email: 'race@example.com',
          pageUrl: PAGE_URL
        })
      )
    );
    expect(results.filter(r => r.status === 200)).toHaveLength(3);
    expect(results.filter(r => r.status === 429)).toHaveLength(7);
    expect(mailer.sendLoginCode).toHaveBeenCalledTimes(3);
  });

  it('keeps the send history for a day', async () => {
    await requestCode('history@example.com');
    const doc = await CodeSend.findOne({ email: 'history@example.com' });
    const day = 24 * 60 * 60 * 1000;
    expect(doc!.purgeAt.getTime() - Date.now()).toBeGreaterThan(day - 15 * 60 * 1000);
  });

  it('rate-limits per IP', async () => {
    const ip = nextIp();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await api('post', '/api/auth/code', { ip }).send({
        email: `ip${i}@example.com`,
        pageUrl: PAGE_URL
      });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every(s => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  describe('confirm purposes (delete-site, delete-account)', () => {
    it("rejects the old generic 'confirm' purpose", async () => {
      const { token } = await createScopedUser('owner@example.com', DOMAIN);
      const res = await api('post', '/api/auth/code', { token }).send({
        purpose: 'confirm'
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Invalid purpose');
    });

    it('requires a scoped token', async () => {
      const anonymous = await api('post', '/api/auth/code').send({
        purpose: 'delete-site'
      });
      expect(anonymous.status).toBe(403);

      const { token } = await createUser('legacy@example.com');
      const legacy = await api('post', '/api/auth/code', { token }).send({
        purpose: 'delete-site'
      });
      expect(legacy.status).toBe(403);
      expect(legacy.body.message).toBe('Please sign in again');
    });

    it("sends the code to the token user's email for the token domain", async () => {
      const { token } = await createScopedUser('owner@example.com', DOMAIN);
      const res = await api('post', '/api/auth/code', { token }).send({
        purpose: 'delete-site',
        email: 'owner@example.com',
        pageUrl: PAGE_URL
      });
      expect(res.status).toBe(200);
      expect(mailer.sendLoginCode).toHaveBeenCalledWith(
        'owner@example.com',
        expect.stringMatching(/^\d{6}$/),
        DOMAIN,
        'delete-site'
      );
      const doc = await LoginCode.findOne({ email: 'owner@example.com' });
      expect(doc?.purpose).toBe('delete-site');
    });

    it('rejects another email or another domain', async () => {
      const { token } = await createScopedUser('owner@example.com', DOMAIN);
      const otherEmail = await api('post', '/api/auth/code', { token }).send({
        purpose: 'delete-site',
        email: 'victim@example.com'
      });
      expect(otherEmail.status).toBe(403);
      const otherDomain = await api('post', '/api/auth/code', { token }).send({
        purpose: 'delete-site',
        pageUrl: 'https://other.example.com/'
      });
      expect(otherDomain.status).toBe(403);
      expect(mailer.sendLoginCode).not.toHaveBeenCalled();
    });

    it('a confirm code cannot be used to sign in', async () => {
      const { token } = await createScopedUser('owner@example.com', DOMAIN);
      await api('post', '/api/auth/code', { token }).send({ purpose: 'delete-site' });
      const code = vi.mocked(mailer.sendLoginCode).mock.calls[0][1];
      const res = await verify('owner@example.com', code);
      expect(res.status).toBe(400);
    });
  });
});

describe('sign-in origin', () => {
  it('refuses code requests and verification from another origin or with no Origin', async () => {
    const body = { email: 'origin@example.com', pageUrl: PAGE_URL };
    const other = await api('post', '/api/auth/code', {
      origin: 'https://evil.example.net'
    }).send(body);
    expect(other.status).toBe(403);
    const none = await api('post', '/api/auth/code', { origin: null }).send(body);
    expect(none.status).toBe(403);
    expect(await LoginCode.exists({ email: 'origin@example.com' })).toBeNull();

    const code = await requestCode('origin@example.com');
    const forged = await api('post', '/api/auth/verify', {
      origin: 'https://evil.example.net'
    }).send({
      email: 'origin@example.com',
      code,
      pageUrl: PAGE_URL
    });
    expect(forged.status).toBe(403);
    expect((await verify('origin@example.com', code)).status).toBe(200);
  });
});

describe('POST /api/auth/verify', () => {
  it('returns a token scoped to the page domain and verifies the user', async () => {
    // Past guest comments of the address
    await api('post', '/api/comments').send(guestComment({ email: 'guest@example.com' }));
    await api('post', '/api/comments').send(
      guestComment({
        email: 'guest@example.com',
        pageUrl: 'https://other.example.com/x',
        pageId: 'other.example.com/x'
      })
    );
    await api('post', '/api/comments').send(
      guestComment({ email: 'someone@example.com' })
    );

    const code = await requestCode('guest@example.com');
    const res = await verify('guest@example.com', code);
    expect(res.status).toBe(200);
    expect(res.body.isOwner).toBe(false);
    expect(res.body.user).toMatchObject({ email: 'guest@example.com', role: 1 });
    expect(typeof res.body.user.id).toBe('string');

    const decoded = jwt.verify(res.body.token, process.env.JWT_SECRET as string) as {
      id: string;
      email: string;
      domain: string;
      exp: number;
      iat: number;
    };
    expect(decoded.domain).toBe(DOMAIN);
    expect(decoded.id).toBe(res.body.user.id);
    expect(decoded.exp - decoded.iat).toBe(90 * 24 * 60 * 60);

    const user = await User.findOne({ email: 'guest@example.com' });
    expect(user?.isVerified).toBe(true);

    const comments = await Comment.find({ email: 'guest@example.com' });
    expect(comments).toHaveLength(2);
    expect(comments.every(c => c.isVerified)).toBe(true);
    const other = await Comment.findOne({ email: 'someone@example.com' });
    expect(other?.isVerified).toBe(false);

    // Code is consumed
    expect(await LoginCode.countDocuments({ email: 'guest@example.com' })).toBe(0);

    // The token works on the API
    const me = await api('get', '/api/users/me', { token: res.body.token });
    expect(me.status).toBe(200);
    expect(me.body.domain).toBe(DOMAIN);
  });

  it('reports isOwner for the owner of the domain site', async () => {
    const { user } = await createUser('siteowner@example.com');
    await createSite(DOMAIN, user._id);
    const code = await requestCode('siteowner@example.com');
    const res = await verify('siteowner@example.com', code);
    expect(res.status).toBe(200);
    expect(res.body.isOwner).toBe(true);
    expect(res.body.user.id).toBe(user.id);
    expect(await User.countDocuments({ email: 'siteowner@example.com' })).toBe(1);
  });

  it('is single-use', async () => {
    const code = await requestCode('once@example.com');
    expect((await verify('once@example.com', code)).status).toBe(200);
    const again = await verify('once@example.com', code);
    expect(again.status).toBe(400);
    expect(again.body.message).toBe('Invalid or expired code');
  });

  it('rejects a wrong code', async () => {
    const code = await requestCode('wrong@example.com');
    const res = await verify('wrong@example.com', wrongCode(code));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Invalid or expired code');
    expect(res.body.token).toBeUndefined();
    // Still valid afterwards
    expect((await verify('wrong@example.com', code)).status).toBe(200);
  });

  it('rejects a code issued for another domain', async () => {
    const code = await requestCode('domain@example.com');
    const res = await verify('domain@example.com', code, 'https://other.example.com/');
    expect(res.status).toBe(400);
  });

  it('rejects an expired code', async () => {
    const code = await requestCode('expired@example.com');
    await LoginCode.updateOne(
      { email: 'expired@example.com' },
      { expiresAt: new Date(Date.now() - 1000) }
    );
    const res = await verify('expired@example.com', code);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Invalid or expired code');
  });

  it('invalidates the code after 5 failed attempts', async () => {
    const code = await requestCode('brute@example.com');
    for (let i = 0; i < 5; i++) {
      const res = await verify('brute@example.com', wrongCode(code));
      expect(res.status).toBe(400);
    }
    const sixth = await verify('brute@example.com', code);
    expect(sixth.status).toBe(400);
    expect(sixth.body.token).toBeUndefined();
    const seventh = await verify('brute@example.com', code);
    expect(seventh.status).toBe(400);
  });

  it('rejects when no code was requested', async () => {
    const res = await verify('nobody@example.com', '123456');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Invalid or expired code');
  });

  it('validates input', async () => {
    const res = await api('post', '/api/auth/verify').send({
      email: 'a@example.com',
      code: { $ne: null },
      pageUrl: PAGE_URL
    });
    expect(res.status).toBe(400);
  });
});

describe('scoped tokens on comments', () => {
  it('posts as the user on the token domain', async () => {
    const { token } = await createScopedUser('member@example.com', DOMAIN, {
      name: 'Member'
    });
    const res = await api('post', '/api/comments', { token }).send({
      body: 'hi',
      pageUrl: 'https://blog.example.com/post',
      pageId: 'blog.example.com/post'
    });
    expect(res.status).toBe(200);
    expect(res.body.email).toBe('member@example.com');
    expect(res.body.isVerified).toBe(true);
  });

  it('a token from domain A posting on domain B is treated as a guest', async () => {
    const { token } = await createScopedUser('member@example.com', 'a.example.com', {
      name: 'Member'
    });
    const withoutIdentity = await api('post', '/api/comments', { token }).send({
      body: 'hi',
      pageUrl: 'https://b.example.com/post',
      pageId: 'b.example.com/post'
    });
    expect(withoutIdentity.status).toBe(400);
    expect(withoutIdentity.body.message).toBe('Email is required, Author is required');

    const asGuest = await api('post', '/api/comments', { token }).send({
      body: 'hi',
      email: 'member@example.com',
      author: 'Someone',
      pageUrl: 'https://b.example.com/post',
      pageId: 'b.example.com/post'
    });
    expect(asGuest.status).toBe(200);
    expect(asGuest.body.author).toBe('Someone');
    expect(asGuest.body.isVerified).toBe(false);
  });

  it('a scoped token cannot delete own comments on another domain', async () => {
    const posted = await api('post', '/api/comments').send(
      guestComment({
        email: 'member@example.com',
        pageUrl: 'https://b.example.com/x',
        pageId: 'b.example.com/x'
      })
    );
    const { token: tokenA } = await createScopedUser(
      'member@example.com',
      'a.example.com'
    );
    const denied = await api('delete', `/api/comments/${posted.body._id}`, {
      token: tokenA
    });
    expect(denied.status).toBe(404);

    const user = await User.findOne({ email: 'member@example.com' });
    const tokenB = signUserToken(user!, 'b.example.com');
    const ok = await api('delete', `/api/comments/${posted.body._id}`, { token: tokenB });
    expect(ok.status).toBe(200);
  });

  it('legacy tokens keep the current behaviour on any domain', async () => {
    const { token } = await createUser('legacy@example.com', { name: 'Legacy' });
    const res = await api('post', '/api/comments', { token }).send({
      body: 'hi',
      pageUrl: 'https://any.example.com/post',
      pageId: 'any.example.com/post'
    });
    expect(res.status).toBe(200);
    expect(res.body.email).toBe('legacy@example.com');
    expect(res.body.isVerified).toBe(true);
  });
});
