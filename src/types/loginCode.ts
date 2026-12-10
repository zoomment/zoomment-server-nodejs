import { Document, Schema } from 'mongoose';

/** Dangerous actions confirmed with an emailed code; a code confirms only its own action */
export const CONFIRM_PURPOSES = ['delete-site', 'delete-account'] as const;
export type TConfirmPurpose = (typeof CONFIRM_PURPOSES)[number];
export type TLoginCodePurpose = 'login' | TConfirmPurpose;

export type TLoginCode = Document & {
  id: string;
  _id: Schema.Types.ObjectId;
  email: string;
  domain: string;
  purpose: TLoginCodePurpose;
  /** HMAC of the code; null once the code was invalidated (too many attempts) */
  codeHash: string | null;
  attempts: number;
  expiresAt: Date;
  /** TTL: when the document may be removed */
  purgeAt: Date;
  createdAt: Date;
  updatedAt: Date;
};
