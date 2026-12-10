import mongoose from 'mongoose';
import crypto from 'crypto';
import Reaction from '@/api/reactions/model';
import Comment from '@/api/comments/model';
import User from '@/api/users/model';
import Site from '@/api/sites/model';
import LoginCode from '@/api/auth/model';
import { CodeSend } from '@/api/auth/throttle';

/**
 * Removes duplicate reactions (same pageId + fingerprint), keeping the most recent one,
 * so the unique { pageId, fingerprint } index can be built.
 */
const dedupeReactions = async () => {
  const duplicates = await Reaction.aggregate([
    { $sort: { updatedAt: -1 } },
    {
      $group: {
        _id: { pageId: '$pageId', fingerprint: '$fingerprint' },
        ids: { $push: '$_id' },
        count: { $sum: 1 }
      }
    },
    { $match: { count: { $gt: 1 } } }
  ]).allowDiskUse(true);

  let removed = 0;
  for (const dup of duplicates) {
    const [, ...extra] = dup.ids;
    const { deletedCount } = await Reaction.collection.deleteMany({
      _id: { $in: extra }
    });
    removed += deletedCount;
  }
  console.log(`Removed ${removed} duplicate reactions`);
};

const HAS_UPPERCASE = /[A-Z]/;

/**
 * Emails are compared lowercased since one address must be one account. Lowercases stored
 * emails; users that differ only by case are merged into the oldest one (their sites move
 * to it; role and verification are kept at their highest).
 */
const lowercaseEmails = async () => {
  const groups = await User.collection
    .aggregate<{
      ids: mongoose.Types.ObjectId[];
      roles: number[];
      verified: boolean[];
      names: string[];
    }>([
      { $sort: { _id: 1 } },
      {
        $group: {
          _id: { $toLower: { $trim: { input: '$email' } } },
          ids: { $push: '$_id' },
          roles: { $push: '$role' },
          verified: { $push: '$isVerified' },
          names: { $push: '$name' }
        }
      },
      { $match: { 'ids.1': { $exists: true } } }
    ])
    .toArray();

  let merged = 0;
  for (const group of groups) {
    const [keep, ...extra] = group.ids;
    await Site.collection.updateMany(
      { userId: { $in: extra } },
      { $set: { userId: keep } }
    );
    await User.collection.deleteMany({ _id: { $in: extra } });
    await User.collection.updateOne(
      { _id: keep },
      {
        $set: {
          role: Math.max(...group.roles.map(r => Number(r) || 1)),
          isVerified: group.verified.some(Boolean),
          name: group.names.find(n => typeof n === 'string' && n.trim()) ?? ''
        }
      }
    );
    merged += extra.length;
  }

  let users = 0;
  for await (const user of User.collection.find({ email: HAS_UPPERCASE })) {
    await User.collection.updateOne(
      { _id: user._id },
      { $set: { email: String(user.email).trim().toLowerCase() } }
    );
    users++;
  }

  // Comments: lowercase the email and fix the gravatar (md5 of the lowercased address)
  let comments = 0;
  for await (const comment of Comment.collection.find({ email: HAS_UPPERCASE })) {
    const email = String(comment.email).trim().toLowerCase();
    const gravatar = crypto.createHash('md5').update(email).digest('hex');
    await Comment.collection.updateOne(
      { _id: comment._id },
      { $set: { email, gravatar } }
    );
    comments++;
  }

  // Pending codes of mixed-case addresses can no longer be verified: drop them
  await LoginCode.collection.deleteMany({ email: HAS_UPPERCASE });

  console.log(
    `Lowercased emails: merged ${merged} duplicate users, updated ${users} users and ${comments} comments`
  );
};

export const migrate = async () => {
  await dedupeReactions();
  await lowercaseEmails();
  await CodeSend.createIndexes();
  await LoginCode.syncIndexes();
  // Replace the old non-unique { pageId, fingerprint } index with the unique one
  await Reaction.syncIndexes();
  await Comment.createIndexes();
  console.log('Migration completed');
};
