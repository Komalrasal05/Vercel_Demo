# Architecture

HTTP: Vercel Node.js Express function -> PostgreSQL (orders, riders, offers, event log). Redis/BullMQ stores dispatch jobs. Vercel Daemon consumes jobs separately. Dispatch uses PostgreSQL row locks and rider capacity checks; acceptance locks order and rider to prevent duplicate assignment. SSE polls the durable event log with event IDs, bounded to 55 seconds; clients reconnect with Last-Event-ID. Payment webhook uses HMAC signature and event deduplication. `/readyz` checks both external services.

**Known gaps:** The original Java and official exam brief were not supplied. Route schemas are provisional. Dispatch retry/offer expiry recovery and full concurrent integration tests are unfinished. Treat this as a starter implementation requiring validation, not a certified exam submission.
