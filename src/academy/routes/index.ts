import { Router } from 'express';
import publicRoutes from './public';
import learnerRoutes from './learner';
import adminRoutes from './admin';

/** The whole academy API. app.ts mounts this once at /api/academy. */
const router = Router();

router.use(publicRoutes);
router.use(learnerRoutes);
router.use('/admin', adminRoutes); // prefix-scoped, so the admin guard never touches other URLs

export default router;
