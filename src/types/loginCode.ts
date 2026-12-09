import { Document, Schema } from 'mongoose';

export type TLoginCodePurpose = 'login' | 'confirm';

export type TLoginCode = Document & {
  id: string;
  _id: Schema.Types.ObjectId;
  email: string;
  domain: string;
  purpose: TLoginCodePurpose;
  /** HMAC of the code; null once the code was invalidated (too many attempts) */
  codeHash: string | null;
  attempts: number;
  /** Send timestamps (for the per-email rate limit) */
  sentAt: Date[];
  expiresAt: Date;
  /** TTL: when the document may be removed */
  purgeAt: Date;
  createdAt: Date;
  updatedAt: Date;
};
