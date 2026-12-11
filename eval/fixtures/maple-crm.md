---
title: Maple
status: alpha
updated: 2026-03-27
---
# Maple: tiny CRM for private tutors

Status: private alpha with 9 tutors.

## Pricing (planned)
- $7/month per tutor.
- Free for tutors with fewer than 5 students.

## Data model
- Students, Sessions, Payments.
- Latest migration: `db/migrations/0007_add_sessions.sql`.
- Session notes are stored as markdown in the `session_notes` column.

## Feedback
- Tutors want parent-facing progress reports.
- Two tutors asked for Google Calendar sync.

## Misc
- Considered charging $12/month with invoicing included; decided against it.
- The logo font is Fraunces.
