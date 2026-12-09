import { describe, it, expect } from 'vitest';
import Visitor from '@/api/visitors/model';
import { api, createUser, createSite } from './helpers';

describe('visitors', () => {
  it('tracks unique visitors atomically under concurrency', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        api('post', '/api/visitors')
          .set('fingerprint', 'same-fp')
          .send({ pageId: 'v.example.com/a' })
      )
    );
    results.forEach(r => expect(r.status).toBe(200));
    expect(await Visitor.countDocuments({ pageId: 'v.example.com/a' })).toBe(1);
  });

  it('rejects non-string pageId', async () => {
    const res = await api('get', '/api/visitors?pageId[$ne]=x');
    expect(res.status).toBe(400);
    const res2 = await api('post', '/api/visitors')
      .set('fingerprint', 'fp')
      .send({ pageId: { $ne: 'x' } });
    expect(res2.status).toBe(400);
  });

  describe('GET /api/visitors/domain', () => {
    const seed = async () => {
      await api('post', '/api/visitors')
        .set('fingerprint', 'a')
        .send({ pageId: 'mine.example.com/p1' });
      await api('post', '/api/visitors')
        .set('fingerprint', 'b')
        .send({ pageId: 'mine.example.com/p1' });
      await api('post', '/api/visitors')
        .set('fingerprint', 'a')
        .send({ pageId: 'mine.example.com/p2' });
    };

    it('requires auth', async () => {
      const res = await api('get', '/api/visitors/domain?domain=mine.example.com');
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Forbidden');
    });

    it('returns 403 for a user who does not own the site', async () => {
      const { user: owner } = await createUser('o@example.com');
      await createSite('mine.example.com', owner._id);
      const { token } = await createUser('other@example.com');
      const res = await api('get', '/api/visitors/domain?domain=mine.example.com', {
        token
      });
      expect(res.status).toBe(403);
    });

    it('returns stats to the owner', async () => {
      const { user: owner, token } = await createUser('o2@example.com');
      await createSite('mine.example.com', owner._id);
      await seed();
      const res = await api('get', '/api/visitors/domain?domain=mine.example.com', {
        token
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        domain: 'mine.example.com',
        pages: [
          { pageId: 'mine.example.com/p1', count: 2 },
          { pageId: 'mine.example.com/p2', count: 1 }
        ]
      });
    });

    it('allows super admins', async () => {
      const { token } = await createUser('root@example.com', { role: 2 });
      await seed();
      const res = await api('get', '/api/visitors/domain?domain=mine.example.com', {
        token
      });
      expect(res.status).toBe(200);
      expect(res.body.pages).toHaveLength(2);
    });

    it('rejects domain injection', async () => {
      const { token } = await createUser('root2@example.com', { role: 2 });
      const res = await api('get', '/api/visitors/domain?domain[$ne]=x', { token });
      expect(res.status).toBe(400);
    });
  });
});
