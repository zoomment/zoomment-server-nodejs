import mongoose, { Schema } from 'mongoose';
import { TLoginCode } from '@/types';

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
      enum: ['login', 'confirm'],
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
    sentAt: {
      type: [Date],
      default: []
    },
    expiresAt: {
      type: Date,
      required: true
    },
    // When the document (and its send history) may be removed; outlives expiresAt so the
    // daily per-email limit survives code expiry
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
