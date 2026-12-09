import mongoose from 'mongoose';

mongoose.Promise = Promise;

// Wrap any user-supplied `$`-prefixed objects in query filters with $eq (NoSQL injection guard).
// Server-side operator filters must be wrapped with mongoose.trusted().
mongoose.set('sanitizeFilter', true);

mongoose.connection.on('error', err => {
  console.error('MongoDB connection error: ' + err);
  process.exit(-1);
});

mongoose.connection.on('connected', () => {
  console.log('MongoDB connected');
});

export default mongoose;
