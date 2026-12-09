import Reaction from '@/api/reactions/model';
import Comment from '@/api/comments/model';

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

export const migrate = async () => {
  await dedupeReactions();
  // Replace the old non-unique { pageId, fingerprint } index with the unique one
  await Reaction.syncIndexes();
  await Comment.createIndexes();
  console.log('Migration completed');
};
