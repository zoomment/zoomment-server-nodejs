import crypto from 'crypto';
import { Request } from 'express';
import mongoose from 'mongoose';
import LoginCode from './model';
import { TLoginCodePurpose } from '@/types';
import {
  BadRequestError,
  ForbiddenError,
  TooManyRequestsError,
  isDuplicateKeyError
} from '@/utils';

export const CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_CODE_ATTEMPTS = 5;
export const CODE_RATE_WINDOW_MS = 10 * 60 * 1000;
export const MAX_CODES_PER_EMAIL = 3;
export const CODE_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
// Bounds brute force to MAX_CODES_PER_EMAIL_PER_DAY * MAX_CODE_ATTEMPTS guesses per email per day
export const MAX_CODES_PER_EMAIL_PER_DAY = 10;

const INVALID_CODE = 'Invalid or expired code';

type CodeKey = { email: string; domain: string; purpose: TLoginCodePurpose };

export const generateCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

/** HMAC of the code, bound to its (email, domain, purpose) and peppered with JWT_SECRET */
export const hashCode = (code: string, key: CodeKey) =>
  crypto
    .createHmac('sha256', process.env.JWT_SECRET as string)
    .update(`${key.purpose}\n${key.domain}\n${key.email}\n${code}`)
    .digest('hex');

/**
 * Creates (or replaces) the active code for (email, domain, purpose) and returns it.
 * Throws 429 when more than MAX_CODES_PER_EMAIL codes were sent to the email within
 * CODE_RATE_WINDOW_MS (counted across domains and purposes; stored in the DB so the
 * limit holds across cluster workers).
 */
export const issueCode = async (key: CodeKey): Promise<string> => {
  const now = new Date();
  const windowStart = now.getTime() - CODE_RATE_WINDOW_MS;

  const dayStart = now.getTime() - CODE_DAILY_WINDOW_MS;

  const existing = await LoginCode.find({ email: key.email }).select('sentAt').lean();
  const sends = existing.flatMap(doc =>
    (doc.sentAt || []).map(t => new Date(t).getTime())
  );
  const recentSends = sends.filter(t => t > windowStart).length;
  const dailySends = sends.filter(t => t > dayStart).length;
  if (recentSends >= MAX_CODES_PER_EMAIL || dailySends >= MAX_CODES_PER_EMAIL_PER_DAY) {
    throw new TooManyRequestsError('Too many codes requested, please try again later');
  }

  const code = generateCode();
  const update = {
    $set: {
      codeHash: hashCode(code, key),
      attempts: 0,
      expiresAt: new Date(now.getTime() + CODE_TTL_MS),
      purgeAt: new Date(now.getTime() + CODE_DAILY_WINDOW_MS)
    },
    $push: { sentAt: { $each: [now], $slice: -MAX_CODES_PER_EMAIL_PER_DAY } }
  };

  try {
    await LoginCode.updateOne(key, update, { upsert: true });
  } catch (e) {
    // Concurrent upsert lost the race on the unique index: the document exists now
    if (!isDuplicateKeyError(e)) throw e;
    await LoginCode.updateOne(key, update);
  }

  return code;
};

/**
 * Verifies and consumes a code. Every check counts as an attempt; after
 * MAX_CODE_ATTEMPTS failed attempts the code is invalidated. Throws 400 on failure.
 */
export const verifyCode = async (key: CodeKey, code: unknown): Promise<void> => {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    throw new BadRequestError(INVALID_CODE);
  }

  const doc = await LoginCode.findOneAndUpdate(
    {
      ...key,
      codeHash: mongoose.trusted({ $type: 'string' }),
      expiresAt: mongoose.trusted({ $gt: new Date() })
    },
    { $inc: { attempts: 1 } },
    { new: true }
  );

  if (!doc || !doc.codeHash) {
    throw new BadRequestError(INVALID_CODE);
  }

  if (doc.attempts > MAX_CODE_ATTEMPTS) {
    // Keep the document (its sentAt still counts towards the per-email limit)
    await LoginCode.updateOne({ _id: doc._id }, { $set: { codeHash: null } });
    throw new BadRequestError('Too many attempts, please request a new code');
  }

  const expected = Buffer.from(doc.codeHash, 'hex');
  const actual = Buffer.from(hashCode(code, key), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    throw new BadRequestError(INVALID_CODE);
  }

  // Single use: only one concurrent request can consume the code
  const consumed = await LoginCode.findOneAndDelete({
    _id: doc._id,
    codeHash: doc.codeHash
  });
  if (!consumed) {
    throw new BadRequestError(INVALID_CODE);
  }
};

/**
 * Confirmation for dangerous actions: verifies `req.body.code` against the 'confirm' code
 * of (req.user.email, req.tokenDomain). Requires a scoped token. Throws 400 if invalid.
 */
export const requireConfirmCode = async (req: Request) => {
  if (!req.user || !req.tokenDomain) {
    throw new ForbiddenError('Please sign in again');
  }
  const code = req.body?.code;
  if (code === undefined || code === null || code === '') {
    throw new BadRequestError('Confirmation code is required');
  }
  await verifyCode(
    { email: req.user.email, domain: req.tokenDomain, purpose: 'confirm' },
    code
  );
};
