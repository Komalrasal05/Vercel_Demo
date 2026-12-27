# Architecture

HTTP: Vercel Node.js Express function -> PostgreSQL (orders, riders, offers, event log). Redis/BullMQ stores dispatch jobs. Vercel Daemon consumes jobs separately. Dispatch uses PostgreSQL row locks and rider capacity checks; acceptance locks order and rider to prevent duplicate assignment. SSE polls the durable event log with event IDs, bounded to 55 seconds; clients reconnect with Last-Event-ID. Payment webhook uses HMAC signature and event deduplication. `/readyz` checks both external services.

**Known gaps:** The original Java and official exam brief were not supplied. Route schemas are provisional. Dispatch retry/offer expiry recovery and full concurrent integration tests are unfinished. Treat this as a starter implementation requiring validation, not a certified exam submission.


# Tomato Live Architecture

## Overview

Tomato Live is a food delivery backend built with TypeScript, Node.js and Express. PostgreSQL stores orders, riders, offers and events. Redis and BullMQ provide the background dispatch queue. The API and dispatch worker are deployed on Vercel, with the worker configured as a daemon.

## Components

| Component | Responsibility |
| --- | --- |
| Express API | Handles orders, rider locations, offers, tracking, payment events and support questions. |
| PostgreSQL | Stores persistent application data and order events. |
| Redis and BullMQ | Pass dispatch jobs from the API to the background worker. |
| Dispatch worker | Finds an available rider near the order, creates an offer and updates the order status. |
| Server-sent events (SSE) | Streams order events to tracking clients. |
| Vercel | Hosts the API and runs the configured dispatch daemon. |

```mermaid
flowchart LR
    Client[Client or Postman] --> API[Express API on Vercel]
    API --> DB[(PostgreSQL)]
    API --> Queue[(Redis and BullMQ)]
    Queue --> Worker[Dispatch daemon]
    Worker --> DB
    API --> Stream[SSE tracking response]
    Stream --> Client
```

## Request and dispatch flow

1. A client sends `POST /api/orders` with a customer ID and coordinates.
2. The API inserts the order, records a `CREATED` event and enqueues a dispatch job. An optional idempotency key lets repeated requests return the existing order.
3. The worker locks the order and checks active riders for available capacity. It sorts eligible riders by distance from the order.
4. The worker creates a pending offer with a 30-second expiry and changes the order to `OFFERED`.
5. The rider retrieves pending, unexpired offers through the offers endpoint.
6. On acceptance, the API locks the relevant records, checks the offer and rider capacity, assigns the rider and records an event.
7. Subsequent status and location updates are recorded for tracking.

The worker handles expired offers when it processes an order again. The supplied worker code does not show a separate timer that schedules another dispatch after an offer expires.

## Order lifecycle

The normal path is `CREATED` → `OFFERED` → `ASSIGNED` → `PICKED_UP` → `DELIVERED`.

The status endpoint also permits cancellation from `CREATED`, `OFFERED` and `ASSIGNED`. The worker creates offers and the acceptance endpoint assigns riders.

## Data model

| Table | Purpose |
| --- | --- |
| `orders` | Customer, coordinates, lifecycle status, rider assignment, payment status, ETA and optional idempotency key. |
| `riders` | Rider ID, coordinates, capacity and active state. |
| `offers` | Order and rider references, offer status and expiry time. |
| `events` | Ordered events used by live tracking. |
| `payment_events` | Records payment event IDs for duplicate detection. |

The initial schema is in `migrations/001_init.sql`. Its `CREATE TABLE IF NOT EXISTS` statements create missing tables and leave existing table definitions unchanged. Apply it to a fresh, dedicated database or use a reviewed migration to change an existing schema.

## API overview

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/healthz` | Check that the API responds. |
| GET | `/readyz` | Check PostgreSQL and Redis connectivity. |
| GET | `/docs` | View the route overview. |
| GET | `/openapi.json` | Retrieve the route specification. |
| POST | `/api/orders` | Create an order. |
| GET | `/api/orders/:id` | Retrieve an order. |
| POST | `/api/orders/:id/status` | Update the order status. |
| GET | `/api/orders/:id/track` | Stream order events. |
| POST | `/api/riders/:id/location` | Update rider coordinates and order ETAs. |
| GET | `/api/riders/:id/offers` | List pending, unexpired offers. |
| POST | `/api/riders/:id/offers/:offerId/accept` | Accept an offer. |
| POST | `/api/eval/actors` | Load evaluation rider data. |
| POST | `/api/payments/webhook` | Record a payment event. |
| POST | `/api/support/ask` | Answer a question using stored order data. |

## Live tracking

The tracking route reads events from PostgreSQL by sequence number, polls every two seconds and sends SSE heartbeats. The supplied implementation ends the stream after approximately 55 seconds. Clients can reconnect using the last event ID or the `since` query parameter.

## Project layout

| Path | Purpose |
| --- | --- |
| `api/index.ts` | Exports the Express app for the Vercel function. |
| `src/app.ts` | Defines API routes and documentation. |
| `src/infra.ts` | Provides database, Redis, queue and event helpers. |
| `src/geo.ts` | Provides distance calculations. |
| `worker/index.ts` | Processes dispatch jobs. |
| `worker/Dockerfile` | Builds the worker image. |
| `migrations/001_init.sql` | Creates the initial database schema. |
| `scripts/` | Contains migration and simulator entry points. |
| `vercel.json` | Defines Vercel routing and daemon configuration. |

## Deployment and verification

The API and worker need to use the same application database and Redis queue. A successful `/readyz` response checks connectivity. It does not verify that dispatch jobs are processed or that every table matches the application schema.

The shared test results showed a successful order creation (`201`), order retrieval (`200`) and a pending rider offer in PostgreSQL. The offer endpoint excludes expired offers, even if the stored offer status still reads `PENDING`. Accepting an offer must be tested before its expiry.

Full lifecycle, expiry/re-dispatch, payment and 200-order/100-rider simulator results remain to be verified. The API documentation is a route overview and should be checked against the exam brief for exact request and response schemas.
