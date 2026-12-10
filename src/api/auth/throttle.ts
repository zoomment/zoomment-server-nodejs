import mongoose, { Schema } from 'mongoose';
import { TooManyRequestsError } from '@/utils';

export const CODE_RATE_WINDOW_MS = 10 * 60 * 1000;
export const MAX_CODES_PER_EMAIL = 3;
export const CODE_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
// Bounds brute force to MAX_CODES_PER_EMAIL_PER_DAY * MAX_CODE_ATTEMPTS guesses per email per day
export const MAX_CODES_PER_EMAIL_PER_DAY = 10;

/** Recent code sends of one email address (across domains and purposes) */
const schema = new Schema(
  {
    email: { type: String, required: true },
    sentAt: { type: [Date], default: [] },
    // MongoDB removes the document a day after the last send
    purgeAt: { type: Date, required: true }
  },
  { timestamps: true }
);

schema.index({ email: 1 }, { unique: true });
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export const CodeSend = mongoose.model('CodeSend', schema);

const sendsSince = (since: Date) => ({
  $size: {
    $filter: {
      input: { $ifNull: ['$sentAt', []] },
      cond: { $gt: ['$$this', since] }
    }
  }
});

/**
 * Records a code send for `email`, or throws 429 when it already got MAX_CODES_PER_EMAIL
 * codes within CODE_RATE_WINDOW_MS or MAX_CODES_PER_EMAIL_PER_DAY within a day.
 * The check and the update are one atomic single-document update, so concurrent
 * requests cannot all pass the check.
 */
export const recordCodeSend = async (email: string, now = new Date()) => {
  // The native collection is used on purpose: the filter is built here (no user input)
  // and needs $expr, which mongoose's sanitizeFilter would wrap.
  const collection = CodeSend.collection as unknown as mongoose.mongo.Collection<{
    email: string;
    sentAt: Date[];
    purgeAt: Date;
    createdAt: Date;
    updatedAt: Date;
  }>;
  try {
    await collection.updateOne(
      { email },
      {
        $setOnInsert: { email, sentAt: [], purgeAt: now, createdAt: now, updatedAt: now }
      },
      { upsert: true }
    );
  } catch (e) {
    // A concurrent request created the document first
    if ((e as { code?: number }).code !== 11000) throw e;
  }

  const windowStart = new Date(now.getTime() - CODE_RATE_WINDOW_MS);
  const dayStart = new Date(now.getTime() - CODE_DAILY_WINDOW_MS);
  const { matchedCount } = await collection.updateOne(
    {
      email,
      $expr: {
        $and: [
          { $lt: [sendsSince(windowStart), MAX_CODES_PER_EMAIL] },
          { $lt: [sendsSince(dayStart), MAX_CODES_PER_EMAIL_PER_DAY] }
        ]
      }
    },
    {
      $push: { sentAt: { $each: [now], $slice: -MAX_CODES_PER_EMAIL_PER_DAY } },
      $set: { purgeAt: new Date(now.getTime() + CODE_DAILY_WINDOW_MS), updatedAt: now }
    }
  );

  if (matchedCount === 0) {
    throw new TooManyRequestsError('Too many codes requested, please try again later');
  }
};
