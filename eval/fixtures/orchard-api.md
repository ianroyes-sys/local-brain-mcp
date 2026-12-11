---
title: Orchard API
status: production
updated: 2026-01-29
---
# Orchard API (internal REST service)

Production base URL: https://api.orchard.example.com/v2
Deployed on Fly.io, primary region `iad`, two machines.

## Limits and auth
- Rate limit: 120 requests per minute per API key.
- Staging rate limit is 600 requests per minute (for load tests only).
- Auth: JWT access tokens that expire after 15 minutes; refresh tokens last 30 days.

## Endpoints worth remembering
- `GET /v2/orchards/:id/yield` returns yield estimates in kilograms.
- `POST /v2/sensors/batch` accepts up to 500 readings per call.

## Ops
- Health check: `/v2/health`.
- Error budget: 99.5% monthly availability.
- On-call rotation is weekly, handoff on Mondays at 10:00.

## History
- v1 was a Flask app; retired 2025-11-30.
