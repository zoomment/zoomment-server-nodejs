import { describe, it, expect, vi } from 'vitest';
import * as mailer from '@/services/mailer';
import { fetchSiteToken } from '@/services/metadata';
import { signUserToken } from '@/services/express';
import Site from '@/api/sites/model';
import User from '@/api/users/model';
import Comment from '@/api/comments/model';
import Vote from '@/api/votes/model';
import Visitor from '@/api/visitors/model';
import { api, createUser, createScopedUser, createSite, guestComment } from './helpers';

vi.mock('@/services/metadata', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/metadata')>()),
  fetchSiteToken: vi.fn()
}));

const DOMAIN = 'blog.example.com';
const DASHBOARD_DOMAIN = 'localhost'; // hostname of DASHBOARD_URL in vitest.config.mts

const ownerWithSite = async (email = 'owner@example.com', domain = DOMAIN) => {
  const { user, token } = await createScopedUser(email, domain);
  const site = await createSite(domain, user._id);
  return { user, token, site };
};

/** Requests a confirm code for an action with the token and returns it (from the mailer mock) */
const confirmCode = async (
  token: string,
  purpose: 'delete-site' | 'delete-account' = 'delete-site'
) => {
  const res = await api('post', '/api/auth/code', { token }).send({ purpose });
  expect(res.status).toBe(200);
  const calls = vi.mocked(mailer.sendLoginCode).mock.calls;
  return calls[calls.length - 1][1];
};

const postComment = async (overrides: Record<string, unknown> = {}) => {
  const res = await api('post', '/api/comments').send(guestComment(overrides));
  expect(res.status).toBe(200);
  return res.body;
};

describe('owner routes auth', () => {
  const routes: Array<['get' | 'post' | 'delete', string]> = [
    ['get', '/api/owner/site'],
    ['post', '/api/owner/site/connect'],
    ['delete', '/api/owner/site'],
    ['get', '/api/owner/comments'],
    ['delete', '/api/owner/comments/507f1f77bcf86cd799439011'],
    ['get', '/api/owner/pages']
  ];

  it.each(routes)('%s %s without token -> 403', async (method, url) => {
    const res = await api(method, url);
    expect(res.status).toBe(403);
  });

  it.each(routes)(
    '%s %s with legacy token -> 403 Please sign in again',
    async (m, url) => {
      const { user, token } = await createUser('legacy@example.com');
      await createSite(DOMAIN, user._id);
      const res = await api(m, url, { token });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Please sign in again');
    }
  );

  it('non-owners get 403 on site management routes', async () => {
    await ownerWithSite();
    const { token } = await createScopedUser('visitor@example.com', DOMAIN);
    for (const [method, url] of [
      ['get', '/api/owner/comments'],
      ['get', '/api/owner/pages'],
      ['delete', '/api/owner/site'],
      ['delete', '/api/owner/comments/507f1f77bcf86cd799439011']
    ] as const) {
      const res = await api(method, url, { token });
      expect(res.status).toBe(403);
    }
  });

  it("an owner's token from another domain does not act on the owned site", async () => {
    const { user } = await ownerWithSite();
    const token = signUserToken(user, 'other.example.com');
    const res = await api('get', '/api/owner/comments', { token });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/owner/site', () => {
  it('not connected -> connected:false + metaTag', async () => {
    const { user, token } = await createScopedUser('new@example.com', DOMAIN);
    const res = await api('get', '/api/owner/site', { token });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      connected: false,
      domain: DOMAIN,
      metaTag: `<meta name="zoomment" content="${user.id}" />`,
      ownedByOther: false
    });
  });

  it('domain owned by someone else -> ownedByOther, no details', async () => {
    await ownerWithSite('someone@example.com');
    const { token } = await createScopedUser('new@example.com', DOMAIN);
    const res = await api('get', '/api/owner/site', { token });
    expect(res.status).toBe(200);
    expect(res.body.connected).toBe(false);
    expect(res.body.ownedByOther).toBe(true);
    expect(res.body.site).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('someone@example.com');
  });

  it('connected -> site summary', async () => {
    const { user, token, site } = await ownerWithSite();
    const res = await api('get', '/api/owner/site', { token });
    expect(res.status).toBe(200);
    expect(res.body.connected).toBe(true);
    expect(res.body.metaTag).toBe(`<meta name="zoomment" content="${user.id}" />`);
    expect(res.body.site._id).toBe(site.id);
    expect(res.body.site.domain).toBe(DOMAIN);
    expect(Object.keys(res.body.site).sort()).toEqual(['_id', 'createdAt', 'domain']);
  });
});

describe('POST /api/owner/site/connect', () => {
  it('rejects a url on another host', async () => {
    const { token } = await createScopedUser('new@example.com', DOMAIN);
    const res = await api('post', '/api/owner/site/connect', { token }).send({
      url: 'https://evil.example.com/'
    });
    expect(res.status).toBe(400);
    expect(fetchSiteToken).not.toHaveBeenCalled();
  });

  it('rejects non-http urls', async () => {
    const { token } = await createScopedUser('new@example.com', DOMAIN);
    const res = await api('post', '/api/owner/site/connect', { token }).send({
      url: `ftp://${DOMAIN}/`
    });
    expect(res.status).toBe(400);
  });

  it('connects the token domain (default url) when the meta tag matches', async () => {
    const { user, token } = await createScopedUser('new@example.com', DOMAIN);
    vi.mocked(fetchSiteToken).mockResolvedValueOnce(user.id);
    const res = await api('post', '/api/owner/site/connect', { token });
    expect(res.status).toBe(200);
    expect(fetchSiteToken).toHaveBeenCalledWith(`https://${DOMAIN}/`);
    expect(res.body.connected).toBe(true);
    expect(res.body.site.domain).toBe(DOMAIN);
    const site = await Site.findOne({ domain: DOMAIN });
    expect(String(site?.userId)).toBe(user.id);
    expect(site?.verified).toBe(true);
  });

  it('uses the provided url on the token domain', async () => {
    const { user, token } = await createScopedUser('new@example.com', DOMAIN);
    vi.mocked(fetchSiteToken).mockResolvedValueOnce(user.id);
    const res = await api('post', '/api/owner/site/connect', { token }).send({
      url: `http://${DOMAIN}/about`
    });
    expect(res.status).toBe(200);
    expect(fetchSiteToken).toHaveBeenCalledWith(`http://${DOMAIN}/about`);
  });

  it('meta tag mismatch -> 404 Meta tag not found', async () => {
    const { token } = await createScopedUser('new@example.com', DOMAIN);
    vi.mocked(fetchSiteToken).mockResolvedValueOnce('someone-else');
    const res = await api('post', '/api/owner/site/connect', { token });
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Meta tag not found');
    expect(await Site.exists({ domain: DOMAIN })).toBeNull();
  });

  it('already connected domain -> Website already exists', async () => {
    await ownerWithSite('someone@example.com');
    const { user, token } = await createScopedUser('new@example.com', DOMAIN);
    vi.mocked(fetchSiteToken).mockResolvedValueOnce(user.id);
    const res = await api('post', '/api/owner/site/connect', { token });
    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Website already exists');
  });
});

describe('DELETE /api/owner/site', () => {
  it('requires a valid confirm code', async () => {
    const { token } = await ownerWithSite();
    const missing = await api('delete', '/api/owner/site', { token }).send({});
    expect(missing.status).toBe(400);

    const code = await confirmCode(token);
    const wrong = await api('delete', '/api/owner/site', { token }).send({
      code: code === '000000' ? '111111' : '000000'
    });
    expect(wrong.status).toBe(400);
    expect(await Site.exists({ domain: DOMAIN })).not.toBeNull();
  });

  it('a login code is not a confirm code', async () => {
    const { token } = await ownerWithSite();
    await api('post', '/api/auth/code').send({
      email: 'owner@example.com',
      pageUrl: `https://${DOMAIN}/`
    });
    const code = vi.mocked(mailer.sendLoginCode).mock.calls[0][1];
    const res = await api('delete', '/api/owner/site', { token }).send({ code });
    expect(res.status).toBe(400);
  });

  it('deletes the site and keeps its comments', async () => {
    const { token, site } = await ownerWithSite();
    await postComment();
    const code = await confirmCode(token);
    const res = await api('delete', '/api/owner/site', { token }).send({ code });
    expect(res.status).toBe(200);
    expect(res.body._id).toBe(site.id);
    expect(await Site.exists({ domain: DOMAIN })).toBeNull();
    expect(await Comment.countDocuments({ domain: DOMAIN })).toBe(1);

    // Code is single-use
    const again = await api('delete', '/api/owner/site', { token }).send({ code });
    expect(again.status).toBe(403);
  });
});

describe('GET /api/owner/comments', () => {
  it('lists site comments newest first, without secrets or other domains', async () => {
    const { token } = await ownerWithSite();
    const first = await postComment({ body: 'first' });
    const second = await postComment({ body: 'second', email: 'other@example.com' });
    await postComment({
      body: 'elsewhere',
      pageUrl: 'https://other.example.com/x',
      pageId: 'other.example.com/x'
    });

    const res = await api('get', '/api/owner/comments', { token });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.hasMore).toBe(false);
    expect(res.body.comments.map((c: { _id: string }) => c._id)).toEqual([
      second._id,
      first._id
    ]);
    for (const c of res.body.comments) {
      expect(c.secret).toBeUndefined();
      expect(c.domain).toBe(DOMAIN);
      expect(typeof c.email).toBe('string');
    }
  });

  it('paginates with strict validation', async () => {
    const { token } = await ownerWithSite();
    await postComment({ body: 'a' });
    await postComment({ body: 'b' });
    const page = await api('get', '/api/owner/comments?limit=1&skip=1', { token });
    expect(page.status).toBe(200);
    expect(page.body.comments).toHaveLength(1);
    expect(page.body).toMatchObject({ total: 2, limit: 1, skip: 1, hasMore: false });

    const bad = await api('get', '/api/owner/comments?limit=abc', { token });
    expect(bad.status).toBe(400);
  });
});

describe('DELETE /api/owner/comments/:id', () => {
  it('deletes a site comment with its replies and votes', async () => {
    const { token } = await ownerWithSite();
    const parent = await postComment();
    const reply = await postComment({ parentId: parent._id });
    await Vote.create({ commentId: parent._id, fingerprint: 'f1', value: 1 });
    await Vote.create({ commentId: reply._id, fingerprint: 'f2', value: -1 });

    const res = await api('delete', `/api/owner/comments/${parent._id}`, { token });
    expect(res.status).toBe(200);
    expect(res.body._id).toBe(parent._id);
    expect(await Comment.countDocuments({ domain: DOMAIN })).toBe(0);
    expect(await Vote.countDocuments()).toBe(0);
  });

  it('404 for comments of another domain or unknown ids', async () => {
    const { token } = await ownerWithSite();
    const elsewhere = await postComment({
      pageUrl: 'https://other.example.com/x',
      pageId: 'other.example.com/x'
    });
    const res = await api('delete', `/api/owner/comments/${elsewhere._id}`, { token });
    expect(res.status).toBe(404);
    expect(await Comment.exists({ _id: elsewhere._id })).not.toBeNull();

    const unknown = await api('delete', '/api/owner/comments/507f1f77bcf86cd799439011', {
      token
    });
    expect(unknown.status).toBe(404);

    const invalid = await api('delete', '/api/owner/comments/bad-id', { token });
    expect(invalid.status).toBe(400);
  });
});

describe('GET /api/owner/pages', () => {
  it('returns pages with views, comment counts and site totals, latest activity first', async () => {
    const { token } = await ownerWithSite();
    await Visitor.create([
      { pageId: `${DOMAIN}/a`, fingerprint: '1', domain: DOMAIN },
      { pageId: `${DOMAIN}/a`, fingerprint: '2', domain: DOMAIN },
      { pageId: `${DOMAIN}/b`, fingerprint: '1', domain: DOMAIN },
      { pageId: 'other.example.com/a', fingerprint: '1', domain: 'other.example.com' }
    ]);
    await postComment({ pageUrl: `https://${DOMAIN}/b`, pageId: `${DOMAIN}/b` });
    await new Promise(resolve => setTimeout(resolve, 10));
    await postComment({ pageUrl: `https://${DOMAIN}/c`, pageId: `${DOMAIN}/c` });
    await postComment({ pageUrl: `https://${DOMAIN}/c`, pageId: `${DOMAIN}/c` });

    const res = await api('get', '/api/owner/pages', { token });
    expect(res.status).toBe(200);
    expect(res.body.totals).toEqual({ pages: 3, comments: 3, views: 3 });
    expect(res.body.total).toBe(3);
    expect(res.body.hasMore).toBe(false);
    const rows = res.body.pages.map(
      (p: { pageId: string; views: number; comments: number }) => [
        p.pageId,
        p.views,
        p.comments
      ]
    );
    // /c and /b have comments (newest first); /a has only views
    expect(rows).toEqual([
      [`${DOMAIN}/c`, 0, 2],
      [`${DOMAIN}/b`, 1, 1],
      [`${DOMAIN}/a`, 2, 0]
    ]);
    expect(res.body.pages[2].lastCommentAt).toBeNull();
  });

  it('searches page paths and paginates, keeping site totals', async () => {
    const { token } = await ownerWithSite();
    await Visitor.create([
      { pageId: `${DOMAIN}/blog/one`, fingerprint: '1', domain: DOMAIN },
      { pageId: `${DOMAIN}/blog/two`, fingerprint: '1', domain: DOMAIN },
      { pageId: `${DOMAIN}/about`, fingerprint: '1', domain: DOMAIN }
    ]);
    const res = await api('get', '/api/owner/pages?q=BLOG&limit=1', { token });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.pages).toHaveLength(1);
    expect(res.body.hasMore).toBe(true);
    expect(res.body.totals.pages).toBe(3);

    const long = await api('get', `/api/owner/pages?q=${'x'.repeat(101)}`, { token });
    expect(long.status).toBe(400);
  });
});

describe('GET /api/owner/comments filters', () => {
  it('filters by page and searches body, author and email (regex-safe)', async () => {
    const { token } = await ownerWithSite();
    await postComment({ body: 'Love the caching part', author: 'Ana' });
    await postComment({ body: 'Tom & Jerry (a+b)', author: 'Bob' });
    await postComment({
      body: 'Other page',
      author: 'Cy',
      pageUrl: `https://${DOMAIN}/other`,
      pageId: `${DOMAIN}/other`
    });

    const byPage = await api(
      'get',
      `/api/owner/comments?pageId=${encodeURIComponent(`${DOMAIN}/other`)}`,
      {
        token
      }
    );
    expect(byPage.body.total).toBe(1);
    expect(byPage.body.comments[0].author).toBe('Cy');

    const byBody = await api('get', '/api/owner/comments?q=CACHING', { token });
    expect(byBody.body.comments.map((c: { author: string }) => c.author)).toEqual([
      'Ana'
    ]);

    const special = await api(
      'get',
      `/api/owner/comments?q=${encodeURIComponent('& Jerry (a+b)')}`,
      { token }
    );
    expect(special.status).toBe(200);
    expect(special.body.comments.map((c: { author: string }) => c.author)).toEqual([
      'Bob'
    ]);

    const byAuthor = await api('get', '/api/owner/comments?q=bob', { token });
    expect(byAuthor.body.total).toBe(1);
  });
});

describe('/api/users/me', () => {
  it('GET returns the user with token domain and ownership', async () => {
    const { user, token } = await ownerWithSite();
    const res = await api('get', '/api/users/me', { token });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: user.id,
      email: 'owner@example.com',
      role: 1,
      domain: DOMAIN,
      isOwner: true
    });
  });

  it('GET with a legacy token -> domain null, isOwner false', async () => {
    const { user, token } = await createUser('legacy@example.com', { name: 'L' });
    await createSite(DOMAIN, user._id);
    const res = await api('get', '/api/users/me', { token });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: user.id,
      name: 'L',
      domain: null,
      isOwner: false
    });
  });

  it('GET without token -> 403', async () => {
    expect((await api('get', '/api/users/me')).status).toBe(403);
  });

  it('DELETE requires a scoped token and a valid confirm code', async () => {
    const { token: legacy } = await createUser('legacy@example.com');
    const legacyRes = await api('delete', '/api/users/me', { token: legacy }).send({
      code: '123456'
    });
    expect(legacyRes.status).toBe(403);

    const { token } = await ownerWithSite();
    const missing = await api('delete', '/api/users/me', { token }).send({});
    expect(missing.status).toBe(400);
    const wrong = await api('delete', '/api/users/me', { token }).send({
      code: '123456'
    });
    expect(wrong.status).toBe(400);
    expect(await User.exists({ email: 'owner@example.com' })).not.toBeNull();
  });

  it('a delete-site code does not delete the account (and vice versa)', async () => {
    const { user, token } = await ownerWithSite();
    const siteCode = await confirmCode(token, 'delete-site');
    const res = await api('delete', '/api/users/me', { token }).send({ code: siteCode });
    expect(res.status).toBe(400);
    expect(await User.exists({ _id: user._id })).not.toBeNull();

    const accountCode = await confirmCode(token, 'delete-account');
    const site = await api('delete', '/api/owner/site', { token }).send({
      code: accountCode
    });
    expect(site.status).toBe(400);
    expect(await Site.exists({ domain: DOMAIN })).not.toBeNull();
  });

  it('an owner of sites cannot delete the account from another site', async () => {
    const { user } = await ownerWithSite();
    const token = signUserToken(user, 'evil.example.net');
    const codeRes = await api('post', '/api/auth/code', { token }).send({
      purpose: 'delete-account'
    });
    expect(codeRes.status).toBe(200);
    const code = vi.mocked(mailer.sendLoginCode).mock.calls[0][1];
    const res = await api('delete', '/api/users/me', { token }).send({ code });
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Delete your account from one of your sites');
    expect(await User.exists({ _id: user._id })).not.toBeNull();
    expect(await Site.exists({ domain: DOMAIN })).not.toBeNull();
  });

  it('a user without sites can delete the account from any site', async () => {
    const { user, token } = await createScopedUser(
      'plain@example.com',
      'any.example.org'
    );
    const code = await confirmCode(token, 'delete-account');
    const res = await api('delete', '/api/users/me', { token }).send({ code });
    expect(res.status).toBe(200);
    expect(await User.exists({ _id: user._id })).toBeNull();
  });

  it('DELETE with a confirm code deletes the user and their sites', async () => {
    const { user, token } = await ownerWithSite();
    await createSite('second.example.com', user._id);
    const code = await confirmCode(token, 'delete-account');
    const res = await api('delete', '/api/users/me', { token }).send({ code });
    expect(res.status).toBe(200);
    expect(res.body._id).toBe(user.id);
    expect(await User.exists({ _id: user._id })).toBeNull();
    expect(await Site.countDocuments({ userId: user._id })).toBe(0);
  });
});

describe('retired website-dashboard routes', () => {
  it('the magic link, user list and unconfirmed account delete answer 410', async () => {
    const { user, token } = await createUser('admin@example.com', { role: 2 });
    expect(
      (await api('post', '/api/users/auth').send({ email: 'a@example.com' })).status
    ).toBe(410);
    expect((await api('get', '/api/users', { token })).status).toBe(410);
    expect((await api('delete', '/api/users', { token })).status).toBe(410);
    expect(await User.exists({ _id: user._id })).not.toBeNull();
  });

  it('a token scoped to the website domain gets no website-dashboard access', async () => {
    const { token } = await createScopedUser('dash@example.com', DASHBOARD_DOMAIN, {
      role: 2
    });
    expect((await api('get', '/api/sites', { token })).status).toBe(403);
    const { token: legacy } = await createUser('legacy@example.com');
    expect((await api('get', '/api/sites', { token: legacy })).status).toBe(200);
  });

  it('website dashboard routes refuse widget-domain tokens', async () => {
    const { token, site } = await ownerWithSite();
    expect((await api('get', '/api/sites', { token })).status).toBe(403);
    expect((await api('get', `/api/comments/sites/${site.id}`, { token })).status).toBe(
      403
    );
  });
});
