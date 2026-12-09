import { describe, it, expect } from 'vitest';
import Reaction from '@/api/reactions/model';
import Vote from '@/api/votes/model';
import { api, guestComment } from './helpers';

describe('votes', () => {
  const makeComment = async () =>
    (await api('post', '/api/comments').send(guestComment())).body._id as string;

  it('toggles votes', async () => {
    const id = await makeComment();
    const v = (value: number) =>
      api('post', '/api/votes').set('fingerprint', 'fp').send({ commentId: id, value });

    expect((await v(1)).body).toMatchObject({ upvotes: 1, downvotes: 0, userVote: 1 });
    expect((await v(-1)).body).toMatchObject({ upvotes: 0, downvotes: 1, userVote: -1 });
    expect((await v(-1)).body).toMatchObject({ upvotes: 0, downvotes: 0, userVote: 0 });
  });

  it('concurrent identical votes never create duplicates', async () => {
    const id = await makeComment();
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        api('post', '/api/votes')
          .set('fingerprint', 'race')
          .send({ commentId: id, value: 1 })
      )
    );
    results.forEach(r => expect(r.status).toBe(200));
    expect(await Vote.countDocuments({ commentId: id })).toBeLessThanOrEqual(1);
  });

  it('invalid ObjectIds -> 400', async () => {
    expect((await api('get', '/api/votes/not-an-id')).status).toBe(400);
    expect((await api('get', '/api/votes?commentIds=abc,def')).status).toBe(400);
    expect((await api('get', '/api/votes?commentIds=a&commentIds=b')).status).toBe(400);
    const post = await api('post', '/api/votes')
      .set('fingerprint', 'fp')
      .send({ commentId: { $ne: null }, value: 1 });
    expect(post.status).toBe(400);
  });

  it('bulk returns counts', async () => {
    const id = await makeComment();
    await api('post', '/api/votes')
      .set('fingerprint', 'fp')
      .send({ commentId: id, value: 1 });
    const res = await api('get', `/api/votes?commentIds=${id}`).set('fingerprint', 'fp');
    expect(res.status).toBe(200);
    expect(res.body[id]).toEqual({ upvotes: 1, downvotes: 0, score: 1, userVote: 1 });
  });
});

describe('reactions', () => {
  const react = (reaction: string, fp = 'fp') =>
    api('post', '/api/reactions')
      .set('fingerprint', fp)
      .send({ pageId: 'r.example.com/p', reaction });

  it('toggles and replaces a single reaction per fingerprint', async () => {
    let res = await react('like');
    expect(res.status).toBe(200);
    expect(res.body.userReaction).toEqual({ reaction: 'like' });

    res = await react('love');
    expect(res.body.userReaction).toEqual({ reaction: 'love' });
    expect(await Reaction.countDocuments({})).toBe(1);

    res = await react('love');
    expect(res.body.userReaction).toBeNull();
    expect(await Reaction.countDocuments({})).toBe(0);
  });

  it('concurrent reactions never create duplicates', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, () => react('like', 'race'))
    );
    results.forEach(r => expect(r.status).toBe(200));
    expect(await Reaction.countDocuments({ fingerprint: 'race' })).toBeLessThanOrEqual(1);
  });

  it('rejects pageId injection on list', async () => {
    const res = await api('get', '/api/reactions?pageId[$ne]=x');
    expect(res.status).toBe(400);
  });

  it('list without fingerprint does not leak another user reaction', async () => {
    await react('like', 'someone');
    const res = await api('get', '/api/reactions?pageId=r.example.com/p');
    expect(res.status).toBe(200);
    expect(res.body.userReaction).toBeNull();
  });
});
