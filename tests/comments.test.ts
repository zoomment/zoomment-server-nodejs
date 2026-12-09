import { describe, it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import * as mailer from '@/services/mailer';
import Comment from '@/api/comments/model';
import Vote from '@/api/votes/model';
import { resetVerificationEmailThrottle } from '@/api/comments/helper';
import { api, createUser, createSite, guestComment, flush } from './helpers';

const createGuestComment = async (overrides: Record<string, unknown> = {}) => {
  const res = await api('post', '/api/comments').send(guestComment(overrides));
  expect(res.status).toBe(200);
  return res.body;
};

describe('POST /api/comments', () => {
  it('creates a guest comment and returns secret + isOwn', async () => {
    const res = await api('post', '/api/comments').send(guestComment());
    expect(res.status).toBe(200);
    expect(res.body.isOwn).toBe(true);
    expect(typeof res.body.secret).toBe('string');
    expect(res.body.email).toBe('guest@example.com');
    expect(res.body.domain).toBe('blog.example.com');
  });

  it('rejects a pageId on a different site than pageUrl', async () => {
    const res = await api('post', '/api/comments').send(
      guestComment({
        pageUrl: 'https://blog.example.com/post',
        pageId: 'victim.example.com/post'
      })
    );
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('pageId does not match pageUrl');
    expect(await Comment.countDocuments({})).toBe(0);
  });

  it('keeps HTML-escaped storage of body/author', async () => {
    const res = await api('post', '/api/comments').send(
      guestComment({ body: 'a < b & <script>alert(1)</script><b>ok</b>' })
    );
    expect(res.status).toBe(200);
    expect(res.body.body).toBe('a &lt; b &amp; <b>ok</b>');
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,hi',
    'ftp://example.com/x',
    'not a url'
  ])('rejects pageUrl %s', async pageUrl => {
    const res = await api('post', '/api/comments').send(guestComment({ pageUrl }));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/page URL/i);
  });

  it('requires email and author for guests', async () => {
    const res = await api('post', '/api/comments').send(
      guestComment({ email: undefined, author: undefined })
    );
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Email is required, Author is required');
  });

  it('joins zod messages', async () => {
    const res = await api('post', '/api/comments').send({ email: 'bad', author: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Invalid email address');
    expect(res.body.message).toContain(', ');
  });

  it('allows logged-in users to post without email/author', async () => {
    const { token } = await createUser('member@example.com', { name: 'Member Name' });
    const res = await api('post', '/api/comments', { token }).send({
      body: 'From a member',
      pageUrl: 'https://blog.example.com/post',
      pageId: 'blog.example.com/post'
    });
    expect(res.status).toBe(200);
    expect(res.body.email).toBe('member@example.com');
    expect(res.body.author).toBe('Member Name');
    expect(res.body.isVerified).toBe(true);
    expect(res.body.isOwn).toBe(true);
  });

  it('logged-in user without name falls back to body.author, then email local part', async () => {
    const { token } = await createUser('noname@example.com');
    const withAuthor = await api('post', '/api/comments', { token }).send({
      body: 'x',
      author: 'Body Author',
      pageUrl: 'https://blog.example.com/post',
      pageId: 'blog.example.com/post'
    });
    expect(withAuthor.body.author).toBe('Body Author');

    const withoutAuthor = await api('post', '/api/comments', { token }).send({
      body: 'x',
      email: 'spoof@example.com',
      pageUrl: 'https://blog.example.com/post',
      pageId: 'blog.example.com/post'
    });
    expect(withoutAuthor.status).toBe(200);
    expect(withoutAuthor.body.author).toBe('noname');
    expect(withoutAuthor.body.email).toBe('noname@example.com');
  });

  describe('parentId validation', () => {
    it('rejects malformed parentId', async () => {
      const res = await api('post', '/api/comments').send(
        guestComment({ parentId: 'abc' })
      );
      expect(res.status).toBe(400);
    });

    it('rejects non-string parentId', async () => {
      const res = await api('post', '/api/comments').send(
        guestComment({ parentId: { $ne: null } })
      );
      expect(res.status).toBe(400);
    });

    it('rejects nonexistent parent', async () => {
      const res = await api('post', '/api/comments').send(
        guestComment({ parentId: '507f1f77bcf86cd799439011' })
      );
      expect(res.status).toBe(400);
    });

    it('rejects parent from another page', async () => {
      const parent = await createGuestComment({ pageId: 'blog.example.com/other' });
      const res = await api('post', '/api/comments').send(
        guestComment({ parentId: parent._id })
      );
      expect(res.status).toBe(400);
    });

    it('accepts parent on same page', async () => {
      const parent = await createGuestComment();
      const res = await api('post', '/api/comments').send(
        guestComment({ parentId: parent._id })
      );
      expect(res.status).toBe(200);
      expect(res.body.parentId).toBe(parent._id);
    });
  });

  describe('verification email', () => {
    it('is NOT sent for an unregistered domain', async () => {
      resetVerificationEmailThrottle();
      await createGuestComment({ email: 'unreg@example.com' });
      await flush();
      expect(mailer.sendEmailVerificationLink).not.toHaveBeenCalled();
      expect(mailer.sendCommentNotification).not.toHaveBeenCalled();
    });

    it('is sent with query/hash stripped for a registered domain, max once per hour', async () => {
      resetVerificationEmailThrottle();
      const { user: owner } = await createUser('owner@example.com');
      await createSite('registered.example.com', owner._id);

      await createGuestComment({
        email: 'reg@example.com',
        pageUrl: 'https://registered.example.com/post/1?utm=x&zoommentToken=evil#frag',
        pageId: 'registered.example.com/post/1'
      });

      await vi.waitFor(() =>
        expect(mailer.sendEmailVerificationLink).toHaveBeenCalledTimes(1)
      );
      const arg = vi.mocked(mailer.sendEmailVerificationLink).mock.calls[0][0];
      expect(arg.pageUrl).toBe('https://registered.example.com/post/1');
      expect(arg.userEmail).toBe('reg@example.com');
      expect(typeof arg.authToken).toBe('string');
      await vi.waitFor(() =>
        expect(mailer.sendCommentNotification).toHaveBeenCalledWith(
          'owner@example.com',
          expect.anything()
        )
      );

      // Second comment from the same address within the hour: no new email
      await createGuestComment({
        email: 'reg@example.com',
        pageUrl: 'https://registered.example.com/post/2',
        pageId: 'registered.example.com/post/2'
      });
      await flush();
      expect(mailer.sendEmailVerificationLink).toHaveBeenCalledTimes(1);
    });

    it('mailer failures do not crash the request', async () => {
      resetVerificationEmailThrottle();
      const { user: owner } = await createUser('owner2@example.com');
      await createSite('fail.example.com', owner._id);
      vi.mocked(mailer.sendEmailVerificationLink).mockRejectedValueOnce(
        new Error('smtp down')
      );
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const res = await api('post', '/api/comments').send(
        guestComment({
          pageUrl: 'https://fail.example.com/p',
          pageId: 'fail.example.com/p'
        })
      );
      expect(res.status).toBe(200);
      await vi.waitFor(() => expect(errSpy).toHaveBeenCalled());
      errSpy.mockRestore();
    });
  });

  it('rate limits comment creation to 5/min per IP', async () => {
    const ip = '192.0.2.77';
    for (let i = 0; i < 5; i++) {
      const res = await api('post', '/api/comments', { ip }).send(guestComment());
      expect(res.status).toBe(200);
    }
    const res = await api('post', '/api/comments', { ip }).send(guestComment());
    expect(res.status).toBe(429);
    expect(res.body.message).toBeTruthy();
  });
});

describe('GET /api/comments', () => {
  it('rejects pageId[$ne] injection', async () => {
    await createGuestComment();
    const res = await api('get', '/api/comments?pageId[$ne]=x');
    expect(res.status).toBe(400);
  });

  it('rejects repeated pageId (array)', async () => {
    const res = await api('get', '/api/comments?pageId=a&pageId=b');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('pageId must be a string');
  });

  it('lists comments for a page without secret/email', async () => {
    await createGuestComment();
    const res = await api('get', '/api/comments?pageId=blog.example.com/post');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.comments[0].secret).toBeUndefined();
    expect(res.body.comments[0].email).toBeUndefined();
  });

  it.each(['limit=0', 'limit=51', 'limit=abc', 'skip=-1', 'skip=1.5'])(
    'validates pagination %s',
    async qs => {
      const res = await api('get', `/api/comments?pageId=x&${qs}`);
      expect(res.status).toBe(400);
    }
  );

  it('replies: invalid ObjectId -> 400', async () => {
    const res = await api('get', '/api/comments/not-an-id/replies');
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/comments/:id', () => {
  it('rejects secret[$ne] injection', async () => {
    const comment = await createGuestComment();
    const res = await api('delete', `/api/comments/${comment._id}?secret[$ne]=x`);
    expect(res.status).toBe(403);
    expect(await Comment.countDocuments({ _id: comment._id })).toBe(1);
  });

  it('rejects non-string secret', async () => {
    const comment = await createGuestComment();
    const res = await api('delete', `/api/comments/${comment._id}?secret=a&secret=b`);
    expect(res.status).toBe(400);
    expect(await Comment.countDocuments({ _id: comment._id })).toBe(1);
  });

  it('rejects wrong secret', async () => {
    const comment = await createGuestComment();
    const res = await api('delete', `/api/comments/${comment._id}?secret=wrong`);
    expect(res.status).toBe(404);
  });

  it('invalid ObjectId -> 400', async () => {
    const res = await api('delete', '/api/comments/xyz?secret=abc');
    expect(res.status).toBe(400);
  });

  it('cascades replies and votes', async () => {
    const parent = await createGuestComment();
    const reply = await createGuestComment({ parentId: parent._id });
    const other = await createGuestComment();

    for (const id of [parent._id, reply._id, other._id]) {
      const r = await api('post', '/api/votes').set('fingerprint', 'fp1').send({
        commentId: id,
        value: 1
      });
      expect(r.status).toBe(200);
    }

    const res = await api(
      'delete',
      `/api/comments/${parent._id}?secret=${parent.secret}`
    );
    expect(res.status).toBe(200);
    expect(res.body._id).toBe(parent._id);

    expect(
      await Comment.countDocuments({
        _id: mongoose.trusted({ $in: [parent._id, reply._id] })
      })
    ).toBe(0);
    expect(await Comment.countDocuments({ _id: other._id })).toBe(1);
    expect(await Vote.countDocuments({})).toBe(1);
    expect(String((await Vote.findOne({}))!.commentId)).toBe(other._id);
  });

  it('logged-in owner can delete by email', async () => {
    const { token } = await createUser('deleter@example.com');
    const created = await api('post', '/api/comments', { token }).send({
      body: 'mine',
      pageUrl: 'https://blog.example.com/post',
      pageId: 'blog.example.com/post'
    });
    const res = await api('delete', `/api/comments/${created.body._id}`, { token });
    expect(res.status).toBe(200);
  });
});

describe('GET /api/comments/sites/:siteId', () => {
  it('invalid ObjectId -> 400', async () => {
    const { token } = await createUser('siteowner@example.com');
    const res = await api('get', '/api/comments/sites/nope', { token });
    expect(res.status).toBe(400);
  });
});
