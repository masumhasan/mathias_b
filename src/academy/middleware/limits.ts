import rateLimit from 'express-rate-limit';

const make = (max: number) =>
  rateLimit({
    windowMs: 60_000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ error: 'Too many requests. Please wait before trying again.' });
    },
  });

/** Each checkout creates an order and a Stripe session. */
export const checkoutLimiter = make(10);
/** Quiz grading is cheap but retakes are unlimited, so slow down brute-force guessing. */
export const quizLimiter = make(30);
