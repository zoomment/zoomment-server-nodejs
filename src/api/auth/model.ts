import mongoose, { Schema } from 'mongoose';
import { TLoginCode, CONFIRM_PURPOSES } from '@/types';

const schema = new Schema<TLoginCode>(
  {
    email: {
      type: String,
      required: true
    },
    domain: {
      type: String,
      required: true
    },
    purpose: {
      type: String,
      enum: ['login', ...CONFIRM_PURPOSES],
      required: true
    },
    codeHash: {
      type: String,
      default: null
    },
    attempts: {
      type: Number,
      default: 0
    },
    expiresAt: {
      type: Date,
      required: true
    },
    // When MongoDB may remove the document
    purgeAt: {
      type: Date,
      required: true
    }
  },
  {
    timestamps: true
  }
);

// One active code per (email, domain, purpose); issuing a new code replaces the old one
schema.index({ email: 1, domain: 1, purpose: 1 }, { unique: true });
// MongoDB removes documents once purgeAt has passed (expiresAt only gates code validity)
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

const model = mongoose.model('LoginCode', schema);
export default model;
