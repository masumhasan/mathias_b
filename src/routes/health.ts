import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';

const router = Router();

const DB_STATE_LABELS = ['disconnected', 'connected', 'connecting', 'disconnecting'] as const;

router.get('/', (_req: Request, res: Response) => {
  const dbState = mongoose.connection.readyState as number;
  const dbStatus = DB_STATE_LABELS[dbState] ?? 'unknown';

  res.json({
    status: dbState === 1 ? 'healthy' : 'degraded',
    database: dbStatus,
    timestamp: new Date().toISOString(),
  });
});

export default router;
