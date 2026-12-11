---
title: Ferry deploy runbook
status: current
updated: 2026-03-02
---
# Ferry: deploy runbook

## Deploy
1. Merge to `main`; CI builds the image `ghcr.io/example/ferry`.
2. Run `./scripts/deploy.sh production`.
3. Watch the health check at `/healthz` until it returns 200.

## Rollback
- Command: `./scripts/rollback.sh --to previous`
- Rollbacks must finish within 90 seconds or page the on-call engineer.

## Facts
- Deploy window: weekdays 09:00 to 16:00 only.
- Database migrations run with `npm run migrate` before the new version takes traffic.
- Canary gets 10% of traffic for 5 minutes.

## Old notes (outdated)
- Before March, rollbacks used `kubectl rollout undo`; do not use it now.
- The old health path was `/status`.
