import './services/mongoose';
import { auth } from './services/express';
import cookieParser from 'cookie-parser';
import bodyParser from 'body-parser';
import express, { ErrorRequestHandler } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import api from './api';
import { AppError, zodErrorMessage } from '@/utils';
import { swaggerSpec } from './services/swagger';
import { ZodError } from 'zod';

/**
 * Parses TRUST_PROXY env var for Express' `trust proxy` setting.
 * unset/empty/"false" -> false, "true" -> true, number -> hop count,
 * anything else is passed through (e.g. "loopback", "10.0.0.0/8, 127.0.0.1").
 */
export const parseTrustProxy = (value: string | undefined): boolean | number | string => {
  if (value === undefined) return false;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'false') return false;
  if (trimmed.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(trimmed)) return parseInt(trimmed, 10);
  return trimmed;
};

const app = express();

// Only trust X-Forwarded-* headers when explicitly configured (see README)
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

// Use the simple (querystring) parser so `?a[$ne]=x` is never turned into an object
app.set('query parser', 'simple');

app.disable('x-powered-by');

// Rate limiting
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 500, // Limit each IP to 500 requests per window
  message: { message: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // Limit each IP to 5 auth requests per window
  message: { message: 'Too many authentication attempts, please try again later' },
  standardHeaders: true,
  legacyHeaders: false
});

app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());
app.use(cookieParser());
app.use(cors());
app.use(auth());

// Apply rate limiting
app.use('/api', generalLimiter);
app.use('/api/users/auth', authLimiter);

// Health check endpoint
const health: express.RequestHandler = (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
};
app.get('/health', health);
app.get('/api/health', health);

// Swagger documentation
app.use(
  '/docs',
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, {
    customCss: '.swagger-ui .topbar { display: none }',
    customSiteTitle: 'Zoomment API Docs'
  })
);

// Swagger JSON endpoint
app.get('/docs.json', (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.send(swaggerSpec);
});

app.use('/api', api);

// JSON 404 for unknown API routes
app.use('/api', (req, res) => {
  res.status(404).json({ message: 'Not found' });
});

// Error handler: always responds with JSON `{ message }`; never leaks internal error details
// eslint-disable-next-line no-unused-vars
const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (res.headersSent) {
    console.error('Error after response was sent:', err);
    return;
  }

  if (err instanceof AppError && err.statusCode < 500) {
    res.status(err.statusCode).json({ message: err.message });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({ message: zodErrorMessage(err) });
    return;
  }

  // Mongoose cast errors (e.g. malformed ObjectId) are client errors
  if (err && err.name === 'CastError') {
    res.status(400).json({ message: 'Invalid id' });
    return;
  }

  // Client errors raised by middleware (e.g. body-parser: malformed JSON, payload too large)
  const status = Number(err?.status || err?.statusCode);
  if (err?.expose === true && status >= 400 && status < 500) {
    res.status(status).json({ message: err.message });
    return;
  }

  console.error(err);
  res.status(500).json({ message: 'Internal server error' });
};

app.use(errorHandler);

export default app;
