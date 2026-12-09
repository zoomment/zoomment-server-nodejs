import mongoose, { Schema } from 'mongoose';
import { TReaction } from '@/types';

const schema = new Schema<TReaction>(
  {
    fingerprint: {
      type: String,
      required: true
    },
    domain: {
      type: String,
      required: true
    },
    pageId: {
      type: String,
      required: true
    },
    reaction: {
      type: String
    }
  },
  {
    timestamps: true
  }
);

// Add indexes for better query performance
// A visitor (fingerprint) holds at most one reaction per page
schema.index({ pageId: 1, fingerprint: 1 }, { unique: true });
schema.index({ domain: 1 });

const model = mongoose.model('Reaction', schema);

export default model;
