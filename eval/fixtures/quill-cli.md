---
title: quill
status: released
updated: 2026-02-02
---
# quill: a markdown linter CLI

Current version: 2.3.1, released 2026-02-02 on npm.
Version 2.3.0 shipped a regex bug in the heading rule and was deprecated the same day.

## Usage
- Install: `npm install -g quill-md-lint`
- Run: `quill check docs/`
- Config file: `.quillrc.json` in the project root.

## Rules
- 14 built-in rules; `no-trailing-space` and `heading-increment` are on by default.
- Custom rules are loaded from `quill-rules/` as ES modules.

## Performance
- Lints 1,000 files in about 2.1 seconds on an M2 laptop.
- Version 1.x took about 9 seconds for the same set.

## Roadmap
- Autofix for list indentation (planned for 2.4).
- A VS Code extension is an idea, not started.
