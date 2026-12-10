import { Router } from 'express';
import { feed } from './controller';

const router = Router();

router.get('/:domain', feed);

export default router;
