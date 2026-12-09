import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requestCode, verify } from './controller';

const limiter = (max: number) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    message: { message: 'Too many authentication attempts, please try again later' },
    standardHeaders: true,
    legacyHeaders: false
  });

const router = Router();

// Per IP: 10 code emails / 15 min (per email: 3 / 10 min, enforced in the controller)
router.post('/code', limiter(10), requestCode);

// Per IP: 30 verification attempts / 15 min (per code: 5 attempts)
router.post('/verify', limiter(30), verify);

export default router;
