import mongoose from 'mongoose';
import logger from '../utils/logger';

let connectionPromise: Promise<void> | null = null;
let listenersRegistered = false;

export async function connectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 1) return;
  if (connectionPromise) return connectionPromise;

  const uri = process.env.MONGODB_URL;
  if (!uri) throw new Error('MONGODB_URL is not defined in environment');

  if (!listenersRegistered) {
    mongoose.connection.on('connected', () => logger.info('MongoDB connected'));
    mongoose.connection.on('error', (err: Error) => logger.error('MongoDB error', { error: err.message }));
    mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
    listenersRegistered = true;
  }

  connectionPromise = mongoose.connect(uri, {
    dbName: 'lawfirm',
    maxPoolSize: Number(process.env.MONGODB_MAX_POOL_SIZE || (process.env.VERCEL ? 5 : 10)),
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
  }).then(() => undefined).catch((err: unknown) => {
    connectionPromise = null;
    throw err;
  });
  return connectionPromise;
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
  connectionPromise = null;
  logger.info('MongoDB disconnected gracefully');
}
