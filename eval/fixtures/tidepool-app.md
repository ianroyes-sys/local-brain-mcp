---
title: Tidepool
status: beta
updated: 2026-03-14
---
# Tidepool (hydration reminders)

Status: TestFlight beta, build 0.9.4 (submitted 2026-03-11).
Repo: `~/code/tidepool`, SwiftUI, iOS 17+.

## Pricing
- Free tier: 3 reminders per day.
- Tidepool Plus: $2.99/month or $19.99/year.
- Considered a $4.99 lifetime unlock in January; dropped it.

## Tech
- Reminder scheduling lives in `Sources/Scheduler/ReminderPlanner.swift`.
- HealthKit writes happen in `Sources/Health/WaterLogger.swift`.
- Widgets target: `TidepoolWidgets`.

## Beta metrics
- 212 TestFlight testers, 61 active in the last 7 days.
- Crash-free sessions: 99.2%.

## Open issues
- Notifications stop after a device restart on iOS 17.2 (ticket TP-41).
- Dark mode contrast on the onboarding screen is too low.

## Scratch
- The old Android prototype used 5 reminders by default; ignore it.
- A competitor charges $3.49/month for the same thing.
