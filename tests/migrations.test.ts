import { describe, it, expect } from 'vitest';
import crypto from 'crypto';
import User from '@/api/users/model';
import Site from '@/api/sites/model';
import Comment from '@/api/comments/model';
import { migrate } from '@/migrations';
import { guestComment } from './helpers';

describe('migrate: lowercase emails', () => {
  it('merges users that differ only by case and lowercases stored emails', async () => {
    // Inserted directly: the unique index is case-sensitive, so both could exist
    const old = await User.collection.insertOne({
      email: 'Alice@Example.com',
      role: 1,
      isVerified: false,
      name: ''
    });
    const dup = await User.collection.insertOne({
      email: 'alice@example.com',
      role: 2,
      isVerified: true,
      name: 'Alice'
    });
    await Site.collection.insertOne({ domain: 'a.example.com', userId: dup.insertedId });
    await Comment.collection.insertOne({
      ...guestComment({ email: 'Alice@Example.com' }),
      domain: 'blog.example.com',
      gravatar: 'stale',
      secret: 's'
    });

    await migrate();

    const users = await User.find({ email: /alice@example\.com/i });
    expect(users).toHaveLength(1);
    const [user] = users;
    expect(String(user._id)).toBe(String(old.insertedId));
    expect(user.email).toBe('alice@example.com');
    expect(user.role).toBe(2);
    expect(user.isVerified).toBe(true);
    expect(user.name).toBe('Alice');
    expect(String((await Site.findOne({ domain: 'a.example.com' }))!.userId)).toBe(
      String(old.insertedId)
    );

    const comment = await Comment.findOne({});
    expect(comment!.email).toBe('alice@example.com');
    expect(comment!.gravatar).toBe(
      crypto.createHash('md5').update('alice@example.com').digest('hex')
    );
  });
});
