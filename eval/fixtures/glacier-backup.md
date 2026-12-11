---
title: Glacier backup script
status: running
updated: 2026-01-30
---
# Glacier: nightly backup script for the home server

## Schedule
- Runs nightly at 02:30 via cron (`30 2 * * *`).
- Keeps 14 daily snapshots and 6 monthly snapshots.

## Storage
- Destination: Backblaze B2 bucket `homelab-glacier`.
- Cost: $0.006 per GB per month; current bill about $1.90/month.
- Encrypted with restic; the password lives in the system keychain, not in the repo.

## Script
- Entry point: `bin/glacier-backup.sh`.
- Logs to `/var/log/glacier.log`, rotated weekly.

## Restore test
- Last full restore test: 2026-01-28, took 42 minutes for 310 GB.
- The previous test, in October, failed because of an expired key.
