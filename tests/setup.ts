import { vi, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';

vi.mock('@/services/mailer', () => ({
  sendEmailVerificationLink: vi.fn(() => Promise.resolve()),
  sendCommentNotification: vi.fn(() => Promise.resolve()),
  sendMagicLink: vi.fn(() => Promise.resolve()),
  sendLoginCode: vi.fn(() => Promise.resolve())
}));

beforeAll(async () => {
  const uri = process.env.MONGODB_URI as string;
  if (!uri.endsWith('/zoomment_test_node')) {
    throw new Error('Tests must run against the zoomment_test_node database');
  }
  await mongoose.connect(uri);
  await Promise.all(Object.values(mongoose.models).map(m => m.init()));
});

beforeEach(async () => {
  vi.clearAllMocks();
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map(c => c.deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
});
