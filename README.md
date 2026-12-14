# mathias_b: EUVisaAdvice backend

Express 4 + TypeScript + MongoDB (Mongoose). Serves the main site (auth, subscriptions, AI legal chat, mailbox sync) and the **Academy** (courses, books, Stripe checkout, private media, studio admin) under `/api/academy`.

## Run locally

```bash
npm ci
cp .env.example .env     # fill in values; see DEPLOY.md for what each one does
npm run dev              # ts-node-dev on PORT (default 3005)
```

**Careful:** a local `.env` that points at the live database and live Stripe keys will act on real data. For manual academy testing use the throwaway setup instead:

```bash
npm run dev:local        # port 5055, in-memory database, demo course, 3 role accounts
```

`dev:local` never reads `.env`. To try checkout, pass a Stripe **test** key: `STRIPE_SECRET_KEY=sk_test_... npm run dev:local` (live keys are refused).

## Scripts

| Command | What it does |
|---|---|
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint on `src` (legacy code still has known `any` errors; the academy folder is clean) |
| `npm run build` | Compile to `dist/` |
| `npm run test:academy` | Academy tests against an in-memory MongoDB with Stripe stubbed (needs the VC++ redistributable on Windows) |

## Layout

```
src/academy/   models, routes, services, storage driver for the academy (mounted at /api/academy)
src/routes/    main-site routes, incl. the Stripe webhook (/api/stripe/webhook)
src/services/  main-site services (auth, Stripe, OpenAI, mail)
tests/academy/ academy tests
uploads/       temp staging for uploads in flight (media itself lives in Cloudflare R2)
```

## Deploying

See [DEPLOY.md](DEPLOY.md): environment variables, nginx limits, Stripe webhook events, smoke test and rollback.
