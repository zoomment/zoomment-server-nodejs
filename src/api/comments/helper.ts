import { TComment, TUser } from '@/types';
import { cleanEmail, cleanName, sanitizeText, sanitizeCommentBody } from '@/utils';
import crypto from 'crypto';
import mongoose from 'mongoose';
import Comment from './model';
import Vote from '@/api/votes/model';

interface CommentInput {
  pageUrl: string;
  email: string;
  author: string;
  parentId?: string;
  body: string;
  pageId: string;
}

export const createCommentData = (obj: CommentInput, user?: TUser) => {
  const url = new URL(obj.pageUrl);
  const email = cleanEmail(obj.email);
  const author = sanitizeText(cleanName(obj.author));
  const parentId = obj.parentId;
  const domain = url.hostname;
  const gravatar = crypto.createHash('md5').update(email).digest('hex');

  const isVerified = !!user && cleanEmail(user.email) === email;

  const data = {
    body: sanitizeCommentBody(obj.body),
    author,
    email,
    domain,
    gravatar,
    parentId,
    isVerified,
    pageUrl: url.href,
    pageId: obj.pageId,
    secret: crypto.randomBytes(20).toString('hex')
  };

  return data;
};

export const getCommentPublicData = (comment: TComment, user?: TUser) => {
  const obj = comment.toObject();
  const isOwn = !!user && cleanEmail(user.email) === cleanEmail(comment.email);

  return {
    _id: obj._id,
    isOwn,
    body: obj.body,
    author: obj.author,
    gravatar: obj.gravatar,
    parentId: obj.parentId,
    createdAt: obj.createdAt,
    isVerified: obj.isVerified
  };
};

/** Base URL for the guest verification link: origin + pathname (query and hash stripped) */
export const getVerificationBaseUrl = (pageUrl: string) => {
  const url = new URL(pageUrl);
  return url.origin + url.pathname;
};

/**
 * In-memory throttle: at most one verification email per address per hour.
 * Per-process only (good enough for a single instance / to stop trivial mail bombing).
 */
const VERIFICATION_EMAIL_INTERVAL_MS = 60 * 60 * 1000;
const verificationEmailSentAt = new Map<string, number>();

export const shouldSendVerificationEmail = (email: string, now = Date.now()) => {
  const key = email.toLowerCase();
  const last = verificationEmailSentAt.get(key);
  if (last !== undefined && now - last < VERIFICATION_EMAIL_INTERVAL_MS) {
    return false;
  }

  // Opportunistic cleanup of expired entries
  if (verificationEmailSentAt.size > 10000) {
    for (const [k, t] of verificationEmailSentAt) {
      if (now - t >= VERIFICATION_EMAIL_INTERVAL_MS) verificationEmailSentAt.delete(k);
    }
  }

  verificationEmailSentAt.set(key, now);
  return true;
};

export const resetVerificationEmailThrottle = () => verificationEmailSentAt.clear();

/** Collects ids of all comments in the reply tree below `id` */
const collectDescendantIds = async (id: string) => {
  const result: string[] = [];
  let frontier = [id];
  // Bounded depth to protect against pathological data
  for (let depth = 0; depth < 20 && frontier.length; depth++) {
    const children = await Comment.find({ parentId: mongoose.trusted({ $in: frontier }) })
      .select('_id')
      .lean();
    frontier = children.map(c => String(c._id));
    result.push(...frontier);
  }
  return result;
};

/** Cascade after deleting comment `id`: removes its reply tree and all their votes */
export const deleteRepliesAndVotes = async (id: string) => {
  const replyIds = await collectDescendantIds(id);
  if (replyIds.length) {
    await Comment.deleteMany({ _id: mongoose.trusted({ $in: replyIds }) });
  }
  await Vote.deleteMany({ commentId: mongoose.trusted({ $in: [id, ...replyIds] }) });
};
