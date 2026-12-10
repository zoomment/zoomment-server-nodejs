import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '@/app';
import Comment from '@/api/comments/model';
import { FEED_SIZE } from '@/api/rss/controller';
import { decodeEntities, escapeXml } from '@/api/rss/feed';
import { api, guestComment } from './helpers';

const DOMAIN = 'blog.example.com';

const post = async (overrides: Record<string, unknown> = {}) => {
  const res = await api('post', '/api/comments').send(guestComment(overrides));
  expect(res.status).toBe(200);
  return res.body;
};

describe('GET /api/rss/:domain', () => {
  it('returns the newest comments of the site as RSS, replies included, other domains excluded', async () => {
    const first = await post({ author: 'Ana', body: 'First <b>bold</b> & more' });
    await new Promise(resolve => setTimeout(resolve, 10));
    await post({ author: 'Bob', body: 'A reply', parentId: first._id });
    await post({
      author: 'Eve',
      body: 'Elsewhere',
      pageUrl: 'https://other.example.com/x',
      pageId: 'other.example.com/x'
    });

    const res = await request(app).get(`/api/rss/${DOMAIN}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/rss\+xml/);
    expect(res.headers['cache-control']).toBe('public, max-age=300');

    const xml = res.text;
    expect(xml).toContain('<title>Comments on blog.example.com</title>');
    const titles = [...xml.matchAll(/<item>\s*<title>([^<]*)<\/title>/g)].map(m => m[1]);
    expect(titles).toEqual(['Bob on /post', 'Ana on /post']);
    expect(xml).not.toContain('Elsewhere');
    // Sanitized HTML body is escaped once for XML, so readers render the <b> tag
    expect(xml).toContain('First &lt;b&gt;bold&lt;/b&gt; &amp;amp; more');
    expect(xml).toContain('<link>https://blog.example.com/post</link>');
    expect(xml).toContain(`<guid isPermaLink="false">${first._id}</guid>`);
  });

  it(`limits the feed to ${FEED_SIZE} comments`, async () => {
    const now = Date.now();
    await Comment.insertMany(
      Array.from({ length: FEED_SIZE + 5 }, (_, i) => ({
        ...guestComment({ body: `c${i}` }),
        domain: DOMAIN,
        secret: `s${i}`,
        createdAt: new Date(now - i * 1000)
      }))
    );
    const res = await request(app).get(`/api/rss/${DOMAIN}`);
    expect(res.status).toBe(200);
    expect(res.text.match(/<item>/g)).toHaveLength(FEED_SIZE);
  });

  it('returns an empty channel for a site without comments, and rejects invalid domains', async () => {
    const empty = await request(app).get('/api/rss/nothing.example.com');
    expect(empty.status).toBe(200);
    expect(empty.text).toContain('<channel>');
    expect(empty.text).not.toContain('<item>');

    for (const bad of [
      'bad_domain!',
      `${'a'.repeat(254)}.com`,
      '-x.com',
      'localhost:3000'
    ]) {
      const res = await request(app).get(`/api/rss/${encodeURIComponent(bad)}`);
      expect(res.status).toBe(400);
    }
  });

  it('keeps unsafe page links out of the feed', async () => {
    await Comment.create({
      ...guestComment({ pageUrl: 'javascript:alert(1)' }),
      domain: DOMAIN,
      secret: 's'
    });
    const res = await request(app).get(`/api/rss/${DOMAIN}`);
    expect(res.text).not.toContain('javascript:');
    expect(res.text).toContain(`<link>https://${DOMAIN}/</link>`);
  });
});

describe('feed helpers', () => {
  it('decodes stored entities and escapes XML', () => {
    expect(decodeEntities('Tom &amp; Jerry &#39;x&#39; &#x41; &bogus;')).toBe(
      "Tom & Jerry 'x' A &bogus;"
    );
    expect(escapeXml('<a href="x">\u0001&\'</a>')).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;'
    );
  });
});
