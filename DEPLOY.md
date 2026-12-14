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
