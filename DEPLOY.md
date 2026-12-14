# Deployment runbook: EU Academy

Two apps run on the EC2 server under PM2:

| App | Folder | PM2 name | Port |
|---|---|---|---|
| Backend (API, Stripe webhook, media) | `mathias_b` | `mathias_b` | 5000 |
| Website + academy pages | `euvisaadvice` | `euvisaadvice` | 3000 |

The website calls the backend through `NEXT_PUBLIC_BACKEND_URL` (for example `https://backend.euvisaadvice.com`).

## 0. Before the first academy deploy

1. **Change the superadmin password** (`mathiasschulze@me.com`) in the app. The old default is in public git history.
2. **Back up on the server:** the backend `.env`, the website `.env.local`, and, until `npm run migrate:r2 -- --yes` has been run, the old `uploads/` folder.
3. **Website `.env.local` is no longer tracked in git.** When the commit that untracks it is pulled, git deletes the server's copy. Keep your backup and restore it after the pull.
4. Never copy a local `.env` to the server: it holds test Stripe keys and `localhost` URLs.

## 1. Backend environment (`mathias_b/.env` on the server)

| Variable | Notes |
|---|---|
| `MONGODB_URL` | Production database |
| `JWT_SECRET` | Long random string |
| `STRIPE_SECRET_KEY` | **Live** key (`sk_live_...`) |
| `STRIPE_WEBHOOK_SECRET` | Signing secret (`whsec_...`) of the live webhook endpoint (section 4) |
| `FRONTEND_URL` | Public website URL, no trailing slash. Used in checkout redirects and emails |
| `ALLOWED_ORIGINS` | Same website origin(s), for CORS |
| `OTP_EMAIL`, `OTP_APP_PASSWORD`, `SMTP_HOST`, `SMTP_PORT` | Sign-up OTP and "you are enrolled" emails |
| `EMAIL`, `APP_PASSWORD`, `IMAP_HOST`, `IMAP_PORT`, `EMAIL_SYNC_ENABLED` | Existing legal-chat mailbox sync |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `LEGAL_CHAT_MODEL` | Existing legal chat |
| `PORT` | `5000` (also set in `ecosystem.config.js`) |
| `SUPERADMIN_PASSWORD` | Only used if the admin account does not exist yet. At least 12 characters. Never overwrites an existing password |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `R2_BUCKET_NAME` | Required. Cloudflare R2 holds all academy media (`academy/<kind>s/<yyyy>/<mm>/`). The server will not start without them |
| `R2_PUBLIC_URL` | Optional. Public domain of the R2 bucket; cover images then load straight from Cloudflare. Set the same value in the website's environment (`next.config.ts` trusts it for `academy/images/**`). Videos/PDFs/audio never use it |
| `ACADEMY_UPLOAD_DIR` | Optional temp folder where an upload waits while it is validated (needs room for one 2 GB video). Default `mathias_b/uploads`. Files are deleted after the R2 upload |
| `REQUEST_TIMEOUT_MS` | Optional. Default 3600000 (60 min) so 2 GB uploads can finish |
| `ACADEMY_ACCESS_CACHE_MS` | Optional. Default 15000 |

## 2. Deploy the backend

```bash
cd mathias_b
git pull
npm ci
npm run build
pm2 startOrReload ecosystem.config.js --update-env
pm2 logs mathias_b --lines 50      # look for "Database connected" and "Server listening"
curl -s -o /dev/null -w "%{http_code}\n" https://<backend>/api/academy/courses   # expect 200, not 404
```

## 3. nginx (backend site)

Uploads of up to 2 GB need these inside the backend `server`/`location` block, then `nginx -t && sudo systemctl reload nginx`:

```nginx
client_max_body_size 2100m;
client_body_timeout 3600s;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
proxy_request_buffering off;   # stream straight to Node instead of buffering 2 GB in nginx first
```

Keep forwarding the client IP (`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`): the rate limiters rely on it. Do not add anything that rewrites the request body on `/api/stripe/webhook`: Stripe's signature check needs the raw body.

Uploaded media can reach 2 GB per file: check free disk with `df -h` and decide on backups (not decided yet).

## 4. Stripe dashboard (live mode)

Developers, then Webhooks: add (or edit) the endpoint `https://<backend>/api/stripe/webhook` with these events:

- `checkout.session.completed`
- `checkout.session.expired`
- `charge.refunded`
- `charge.dispute.created`
- `charge.dispute.updated`
- `charge.dispute.closed`
- plus the subscription events that were already enabled for the existing site

Copy the endpoint's signing secret into `STRIPE_WEBHOOK_SECRET`, run `pm2 restart mathias_b --update-env`, then use "Send test webhook" in Stripe and confirm it shows `200`. A "No signatures found" error means the secret does not belong to that endpoint.

## 5. Deploy the website

`NEXT_PUBLIC_BACKEND_URL` is **baked in at build time**. Set it in `euvisaadvice/.env.local` on the server first, then:

```bash
cd euvisaadvice
git pull
npm ci
npm run build
pm2 startOrReload ecosystem.config.js --update-env
```

Changing the URL later needs another build. (If the site is hosted on Netlify instead, set the variable in the Netlify dashboard; `netlify.toml` is present.)

## 6. Smoke test after deploy

1. `/courses` lists the published courses and covers load.
2. Sign up with a throwaway email. The sign-up response must **not** contain an `otp` field: if it does, the backend is not running with `NODE_ENV=production` and is leaking verification codes. (`ecosystem.config.js` sets it; a manual `node dist/server.js` does not.) Then log in as a student.
3. Open a course: the consent box blocks the Buy button until ticked.
4. Make one small real purchase, confirm access appears in My Learning and the receipt email arrives, then refund it from the studio and confirm access is removed.
5. Play a video and seek forward (proves Range streaming through nginx).
6. Log in as admin: `/studio` opens. As a student: `/studio` is refused.
7. Upload one large video in the studio (proves nginx limits).

## 7. Rollback

```bash
cd mathias_b
git checkout <previous-commit>
npm ci && npm run build
pm2 startOrReload ecosystem.config.js --update-env
```

Deploys do not migrate data and the new order fields (`termsAcceptedAt`, `termsVersion`, status `disputed`) are optional, so rolling the code back needs no database change. Do the same in `euvisaadvice` if the website must go back too. Uploaded media is never touched by a deploy.

## 8. Deploy the API to Vercel

The `framework: "express"` setting in `vercel.json` makes Vercel build the exported Express app at `src/app.ts` as a Node Function, rather than treating the project as a static site. Keep `vercel.json` free of a `functions` glob: that setting targets functions under `api/` and conflicts with Express framework routing. The project name should be `euvisa-api`; the short custom API address is `https://api.euvisaadvice.com` (add it under the Vercel project's **Settings → Domains**). Before assigning that domain, Vercel's generated `https://euvisa-api.vercel.app` address can be used.

### Configure storage and production environment

Academy media is uploaded directly from the browser to R2, not through a Vercel Function. In the Cloudflare dashboard, add an R2 bucket CORS rule allowing the production frontend origin and the Vercel frontend origin:

```json
[
  {
    "AllowedOrigins": ["https://euvisaadvice.com", "https://<frontend-project>.vercel.app"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["content-type", "range"],
    "ExposeHeaders": ["etag", "content-length", "content-range", "accept-ranges"],
    "MaxAgeSeconds": 3600
  }
]
```

In the backend Vercel project, configure these **Production** environment variables before deploying:

- `MONGODB_URL`, `JWT_SECRET`, `MONGODB_MAX_POOL_SIZE=5`
- `ALLOWED_ORIGINS` — comma-separated exact frontend origins (no trailing slash)
- `FRONTEND_URL` — the production frontend origin (no trailing slash)
- `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `R2_BUCKET_NAME`; optionally `R2_PUBLIC_URL`
- The existing Stripe settings: `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`
- Existing application email/AI settings required by enabled features: `OTP_EMAIL`, `OTP_APP_PASSWORD`, `SMTP_HOST`, `SMTP_PORT`, `EMAIL`, `APP_PASSWORD`, `OPENAI_API_KEY`
- `SUPERADMIN_PASSWORD` only if the existing database does not already contain the superadmin account; use a unique password of at least 12 characters

Use the existing production database and Stripe credentials; do not copy local `.env` values. Confirm the database provider allows connections from the Vercel deployment (use a Vercel static egress IP option if the database requires IP allowlisting). Vercel supplies `NODE_ENV` and `VERCEL`; file logging is disabled in favor of Vercel logs.

### Deploy, then attach the API domain

From PowerShell:

```powershell
Set-Location C:\20300\github\mathias\mathias_b
vercel --version
vercel link
# Create/link the project as "euvisa-api" and use this folder as its root.
vercel --prod
```

The Vercel Express framework requires CLI version 47.0.5 or newer.

Add `api.euvisaadvice.com` in the Vercel project's **Settings → Domains** and apply the DNS record Vercel displays. Verify `https://api.euvisaadvice.com/api/health` reports a healthy database before deploying the frontend. Update the Stripe live webhook destination to `https://api.euvisaadvice.com/api/stripe/webhook` and set the newly issued signing secret in the Vercel environment, then redeploy the backend.

Mailbox IMAP synchronization, repair, and its cron schedule are intentionally disabled in this deployment. Existing database records are not deleted. The legacy multipart upload endpoint is also disabled on Vercel; the studio frontend uses the R2 direct-upload endpoints instead. Single PUT uploads go directly to R2, with backend size and file-signature verification before an asset becomes usable. Protected video/PDF/audio requests are authorized by the API and then redirected to a five-minute signed R2 URL, so media bytes do not consume Vercel Function time.

## 9. Deploy the frontend after the API

The frontend's production build now fails early if `NEXT_PUBLIC_BACKEND_URL` is missing or points to localhost. After the API health check succeeds, link the frontend project, set the API origin, and deploy:

```powershell
Set-Location C:\20300\github\mathias\euvisaadvice
vercel link
# Create/link the project as "euvisaadvice" and use this folder as its root.
vercel env add NEXT_PUBLIC_BACKEND_URL production
# Enter https://api.euvisaadvice.com (or the generated euvisa-api Vercel URL until the custom domain is attached).
# If R2_PUBLIC_URL is configured in the backend, set the same value in the frontend project.
vercel --prod
```

Add `euvisaadvice.com` to the frontend Vercel project's **Settings → Domains** and apply the DNS records shown there. If using a different production hostname, update the backend's `ALLOWED_ORIGINS`, `FRONTEND_URL`, and R2 bucket CORS origins, then redeploy the backend. `NEXT_PUBLIC_BACKEND_URL` is a build-time value, so changing it always requires a new frontend deployment.
