import http from 'http';
import mongoose from './services/mongoose';
import app from './app';
import { migrate } from './migrations';

// Validate required environment variables
const requiredEnvVars = ['JWT_SECRET', 'MONGODB_URI'];
for (const envVar of requiredEnvVars) {
  if (!process.env[envVar]) {
    console.error(`Missing required environment variable: ${envVar}`);
    process.exit(1);
  }
}

if (process.env.JWT_SECRET && process.env.JWT_SECRET.length < 15) {
  console.error('JWT_SECRET must be at least 15 characters');
  process.exit(1);
}

mongoose.connect(process.env.MONGODB_URI || '');

const server = http.createServer(app);
setImmediate(() => {
  server.listen(process.env.PORT, () => {
    console.log('Express server listening on http://localhost:%s/', process.env.PORT);
    console.log('API Docs available at http://localhost:%s/docs', process.env.PORT);
  });
});

if (process.env.MIGRATION) {
  migrate()
    .then(() => {
      console.log('Migration completed successfully');
      process.exit(0);
    })
    .catch(e => {
      console.error('Migration failed:', e);
      process.exit(1);
    });
}

export default server;
