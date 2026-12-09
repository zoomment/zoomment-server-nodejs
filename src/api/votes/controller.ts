import mongoose from 'mongoose';
import Vote from './model';
import Comment from '@/api/comments/model';
import { asyncRoute } from '@/services/express';
import {
  BadRequestError,
  NotFoundError,
  assertObjectId,
  isObjectId,
  getFingerprint,
  isDuplicateKeyError
} from '@/utils';

/**
 * POST /votes
 * Body: { commentId, value: 1 | -1 }
 * Header: fingerprint
 *
 * - If no vote exists: create vote
 * - If same vote exists: remove vote (toggle off)
 * - If opposite vote exists: update vote
 */
export const vote = asyncRoute(async (req, res) => {
  const fingerprint = getFingerprint(req.headers.fingerprint, true, 'voting') as string;
  const { commentId, value } = req.body;

  if (!commentId) {
    throw new BadRequestError('commentId is required');
  }

  assertObjectId(commentId, 'commentId');

  if (value !== 1 && value !== -1) {
    throw new BadRequestError('value must be 1 (upvote) or -1 (downvote)');
  }

  // Check if comment exists
  const comment = await Comment.exists({ _id: commentId });
  if (!comment) {
    throw new NotFoundError('Comment not found');
  }

  const filter = { commentId, fingerprint };

  // Same vote -> toggle off (atomic, only matches when the stored value is the same)
  const removed = await Vote.deleteOne({ ...filter, value });

  if (removed.deletedCount === 0) {
    // No vote or opposite vote -> set value (atomic upsert)
    try {
      await Vote.updateOne(filter, { $set: { value } }, { upsert: true });
    } catch (e) {
      // Concurrent request inserted first; apply our value to the existing vote
      if (!isDuplicateKeyError(e)) throw e;
      await Vote.updateOne(filter, { $set: { value } });
    }
  }

  // Get updated vote counts
  const counts = await getVoteCounts(commentId);
  const userVote = await Vote.findOne(filter);

  res.json({
    commentId,
    ...counts,
    userVote: userVote?.value || 0
  });
});

/**
 * GET /votes/:commentId
 * Header: fingerprint (optional)
 * Returns vote counts for a comment
 */
export const get = asyncRoute(async (req, res) => {
  const commentId = assertObjectId(req.params.commentId, 'commentId');
  const fingerprint = getFingerprint(req.headers.fingerprint, false);

  const counts = await getVoteCounts(commentId);

  let userVote = 0;
  if (fingerprint) {
    const vote = await Vote.findOne({ commentId, fingerprint });
    userVote = vote?.value || 0;
  }

  res.json({
    commentId,
    ...counts,
    userVote
  });
});

/**
 * GET /votes?commentIds=id1,id2,id3
 * Header: fingerprint (optional)
 * Returns vote counts for multiple comments
 */
export const getBulk = asyncRoute(async (req, res) => {
  const raw = req.query.commentIds;
  if (raw !== undefined && typeof raw !== 'string') {
    throw new BadRequestError('commentIds must be a comma-separated string');
  }

  const commentIds = [...new Set((raw || '').split(',').filter(Boolean))];
  const fingerprint = getFingerprint(req.headers.fingerprint, false);

  if (commentIds.length === 0) {
    throw new BadRequestError('commentIds is required');
  }

  if (!commentIds.every(isObjectId)) {
    throw new BadRequestError('Invalid commentIds');
  }

  // Get all votes for these comments
  const votes = await Vote.find({ commentId: mongoose.trusted({ $in: commentIds }) });

  // Calculate counts per comment
  const result: Record<
    string,
    { upvotes: number; downvotes: number; score: number; userVote: number }
  > = {};

  for (const id of commentIds) {
    const commentVotes = votes.filter(v => String(v.commentId) === id);
    const upvotes = commentVotes.filter(v => v.value === 1).length;
    const downvotes = commentVotes.filter(v => v.value === -1).length;
    const userVote = fingerprint
      ? commentVotes.find(v => v.fingerprint === fingerprint)?.value || 0
      : 0;

    result[id] = {
      upvotes,
      downvotes,
      score: upvotes - downvotes,
      userVote
    };
  }

  res.json(result);
});

// Helper to get vote counts for a comment
async function getVoteCounts(commentId: string) {
  const [upvotes, downvotes] = await Promise.all([
    Vote.countDocuments({ commentId, value: 1 }),
    Vote.countDocuments({ commentId, value: -1 })
  ]);

  return {
    upvotes,
    downvotes,
    score: upvotes - downvotes
  };
}
