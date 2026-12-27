# Tomato Live TypeScript backend

**Status: new implementation, not a verified Java migration or exam-contract match.** The original Java project was not available for inspection. This project does not overwrite it.

## Local setup
1. Install Node.js 24+, PostgreSQL and Redis (or use hosted endpoints).
2. Copy `.env.example` to `.env` and replace secrets and connection strings.
3. Run `npm install`, `npm run build`, `npm run migrate`.
4. In terminal A run `npm run dev`; in terminal B run `npm run worker` (after build).
5. Check `http://localhost:3000/healthz`, `/readyz`, `/docs`.
6. Run `npm run simulate` for 100 riders and 200 orders. **This modifies your configured database.**

## Vercel deployment
1. Create an independent GitHub repository for this TypeScript project (do not replace Java).
2. Push project contents to GitHub. In Vercel: Add New > Project > Import Git Repository.
3. Set Root Directory to the folder containing `vercel.json` and `package.json`.
4. Under Settings > Environment Variables add `DATABASE_URL`, `REDIS_URL`, `EVAL_TOKEN`, `PAYMENT_WEBHOOK_SECRET` for Production. Do not commit `.env`.
5. Provision external PostgreSQL and Redis with public TLS URLs. Apply migration from your local machine using `npm run migrate` against the production database after backup.
6. Deploy. Vercel Daemon runs in production only; inspect build logs and daemon logs. Check `/healthz`, `/readyz`, `/docs` on the actual deployment URL.
7. Exercise order create, offer list, offer accept, status transition and tracking. Do not assume passing until tested.

## Contract assumptions
Provisional request bodies: `POST /api/orders` accepts `{customerId,lat,lng}` and optional `Idempotency-Key`; `POST /api/eval/actors` accepts `{riders:[{id,lat,lng,capacity}]}` with `x-eval-token`; `POST /api/orders/:id/status` accepts `{status}`; `POST /api/riders/:id/location` accepts `{lat,lng}`; `POST /api/support/ask` accepts `{orderId,question}`. Webhook requires `x-payment-signature` as hex HMAC SHA256 of raw JSON, and `{eventId,orderId,status}`. **These are NOT confirmed against the exam brief.**

## Limitations
- Current dispatch creates one offer per order and relies on retry; offer expiry does not automatically schedule a new dispatch job. Add delayed expiry/re-dispatch before production grading.
- SSE uses 55-second windows, 2-second DB polling, `Last-Event-ID` reconnect. It does not promise an uninterrupted connection.
- Payment webhook uses a generic HMAC scheme, not a specific provider integration.
- Support answers are database-grounded, not generative AI.
- Free tiers may suspend, rate-limit, cap connections, or exhaust quotas. A continuously running daemon consumes Vercel Hobby memory quota even while idle. Do not upgrade without consent.
- Simulator enqueues 200 orders and seeds 100 riders; it is not an end-to-end load or correctness verification.
