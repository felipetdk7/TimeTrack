# SPEC-003: Cloudflare Workers + D1 backend

status: implemented

## Summary

Production backend on Cloudflare Workers (Hono) + D1 with SPA assets, Google OAuth, calendar suggestions, reports, and admin catalog import.

## Acceptance criteria

- AC-1: `npm run lint` and `npm run build` pass; D1 migrations apply locally.
- AC-2: Session auth with domain restriction, dev-login 404 in production.
- AC-3: Timer, manual entries, overlap and lockDays enforcement via API.
- AC-4: Admin catalog import; calendar confirm with manual project/task pick.
- AC-5: Reports summary + CSV with BOM; smoke and calendar parser tests pass.