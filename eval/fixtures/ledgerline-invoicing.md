---
title: Ledgerline
status: live
updated: 2026-02-18
---
# Ledgerline: invoicing for freelancers

Live at https://ledgerline.example.com since 2026-01-20.
Stack: Next.js 15, Postgres on Neon, Stripe Checkout for card payments.

## Plans
| Plan | Price | Seats |
|---|---|---|
| Solo | $9/mo | 1 |
| Studio | $24/mo | up to 5 |

## Invoicing rules
- Default terms are Net 14. (The first version used Net 30; changed in February.)
- Late fee: 1.5% per month, applied by `lib/invoices/lateFees.ts`.
- Reminder emails go out 3 days before the due date and on the due date.
- PDF rendering: `lib/pdf/renderInvoice.tsx` using react-pdf.

## Todo
- Add multi-currency (EUR first).
- Move cron jobs from Vercel Cron to a queue.

## Distractors
- Competitor InvoiceNest charges $12/mo for one seat.
- The staging database is `ledgerline_staging` and is wiped every Sunday.
