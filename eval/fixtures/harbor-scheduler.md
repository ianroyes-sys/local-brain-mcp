---
title: Harbor
status: building
updated: 2026-04-07
---
# Harbor: booking app for dog groomers

Status: building, private demo for two groomers. Target launch: 2026-06-01.

## Business model
- $29/month per shop, unlimited staff.
- Card-on-file no-show fee: groomers choose $10, $15 or $25.
- Deposit holds are released after 48 hours.

## Code
- Availability engine: `src/booking/slots.ts` (15-minute grid).
- SMS reminders: Twilio, sent 24 hours before each appointment.
- Database: SQLite in dev, Postgres in production.

## Feedback from demo shops
- Shop A wants breed-based duration presets (e.g. doodles take 2.5 hours).
- Shop B asked for a waitlist.

## Not decided
- Whether to charge per groomer instead of per shop.
- A marketplace listing page was discussed but parked.
