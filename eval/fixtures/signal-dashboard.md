---
title: Signal dashboard
status: production
updated: 2026-03-18
---
# Signal: product analytics dashboard

## Data
- Events land in ClickHouse table `events_v2`.
- Raw events are kept for 400 days; daily rollups forever.
- Dashboard tiles refresh every 5 minutes.

## Access
- SSO through the company Google Workspace.
- Viewer role is read-only; only admins can create tiles.

## Costs
- ClickHouse Cloud: about $310/month at current volume.
- Expected to reach $450/month after the mobile SDK ships.

## Known issues
- Funnel tiles time out for ranges over 180 days.
- The old Postgres events table `events_v1` is read-only and will be dropped.
