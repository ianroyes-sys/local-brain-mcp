---
title: Relay bot
status: running
updated: 2026-01-12
---
# Relay: Discord bot for a study group

Runs on a Raspberry Pi 4 in a closet, under systemd (`relay.service`).

## Commands
- Prefix: `!relay`
- `!relay remind <time> <text>` schedules a reminder.
- `!relay pomodoro` starts a 25-minute timer.

## Limits
- Memory cap: 256 MB (set in the systemd unit).
- Reminders are stored in `data/reminders.json`.

## Notes
- Written in Python 3.12 with discord.py 2.4.
- The group has 23 members.
- An earlier version ran on a free Heroku dyno until that plan ended.
