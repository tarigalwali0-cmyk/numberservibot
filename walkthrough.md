# Security Summary

Following a full 20-point security audit across the backend routes, SQLite database persistence, authentication/session management, Telegram webhook handler, provider integrations, and React frontend, all identified vulnerabilities were remediated and verified without disrupting storefront customer flows or first-run admin setup.

### Summary of Hardening & Fixes
- **Credential & Secret Protection**: `db.getAllSettings()` now filters sensitive keys (including `admin_passcode_hash`, `admin_session_epoch`, and provider API keys) by default so they never appear in public bootstrap payloads, settings responses, or workspace JSON backups. Webhook and upstream error messages are automatically redacted before being stored or returned to callers, and short Telegram webhook secrets (`<= 12` chars) are fully masked (`••••••••`) in admin views.
- **Admin Session Rotation on Passcode Change**: Added a persistent `admin_session_epoch` counter verified inside every Bearer session check. Claiming or rotating the admin passcode immediately bumps the epoch and revokes prior tokens so stale sessions cannot remain active, while issuing a fresh token to the admin client.
- **Authoritative Server-Side Pricing**: Customer purchase endpoints (`/api/providers/catalog/:providerId/order` and `/api/providers/herosms/order`) strictly ignore client-supplied price hints on unlisted services and reject non-existent catalog IDs with HTTP `404` before any balance check or deduction occurs. Admin-only sandbox testing continues to work with an explicit internal opt-in.
- **Strict Caller Ownership (IDOR Prevention)**: `verifyOrderCallerAccess` now requires non-admin callers to pass a matching positive `userId` on order actions (`/check-sms`, `/check-smm`, `/cancel-sms`, `/replace-sms`), and the storefront UI sends `data.currentUser.telegram_id` on every polling and manual check request.
- **Schema Validation & Bounds**: Workspace backup imports (`applyWorkspaceBackup`) strictly validate and sanitize categories, services, bot buttons (`url` targets require `http:`/`https:`), required channels, payment methods, default system buttons, and non-sensitive settings. Admin service updates and catalog imports enforce finite price caps (`<= 100,000`) and bounded string lengths.
- **XSS & Safe External Links**: Added `sanitizeExternalHref` to allow only `http:` and `https:` URLs on custom admin quick-access buttons and required channel invite links in `StorefrontView.tsx`, enforcing `rel="noopener noreferrer"` and rendering plain non-clickable labels for rejected URLs.
- **Telegram Webhook Hardening**: `POST /api/telegram/webhook` enforces payload shape validation (`400` on invalid shapes or non-positive `update_id`) and bounded replay deduplication (`2000` recent update IDs) evaluated after secret token verification succeeds.

---

## PoC Verification

All checks below were executed against the running Express router (`server/app.ts`) and database layer via `npx tsx --test server/security/securityFirewall.test.ts` (part of the full 160-test suite, all passing):

1. **Public Settings Secret Exposure (`GET /api/bootstrap`)**:
   - Stored test values for `herosms_api_key`, `jap_api_key`, and `admin_passcode_hash` in SQLite.
   - Requested `GET /api/bootstrap` and verified `settings` returned `undefined` for `herosms_api_key`, `jap_api_key`, `admin_passcode_hash`, and `admin_session_epoch`.
2. **Stale Admin Token Invalidation After Passcode Change (`POST /api/admin/auth/change-passcode`)**:
   - Claimed initial passcode (`tokenA`), logged in separately (`tokenB`), verified both could access `GET /api/admin/overview`, then rotated passcode using `tokenB` to receive `tokenC`.
   - Verified both `tokenA` and `tokenB` immediately failed with `401 Unauthorized` while `tokenC` returned `200 OK`.
3. **Catalog Price Spoofing (`POST /api/providers/catalog/bulkfollows/order`)**:
   - Submitted an unlisted `serviceId` (`spoofed_999999`) with `unitPrice: 0.00001`.
   - Verified the server rejected the request with `404` and the customer wallet balance remained completely unchanged.
4. **Missing/Mismatched Caller Check on Order Inspection (`POST /api/orders/:id/check-sms`)**:
   - Created an active SMS order for Customer A, then attempted to check its code without `userId` (`403 Forbidden`) and with Customer B's `userId` (`403 Forbidden`).
   - Verified Customer A's matching `userId` succeeded with `200 OK`.
5. **Backup Sanitization & Safe External Link Rendering (`POST /api/admin/backup/import`, `sanitizeExternalHref`)**:
   - Submitted a backup payload containing a `javascript:alert(...)` URL bot button, a `data:text/html,...` channel link, and an attempted override of `herosms_api_key`.
   - Verified unsafe URLs were dropped, `herosms_api_key` remained intact, and `sanitizeExternalHref` returned `null` for `javascript:` / `data:` URIs while preserving `https://t.me/...`.
6. **Telegram Webhook Validation & Replay Deduplication (`POST /api/telegram/webhook`)**:
   - Verified array payloads return `400`, wrong secret headers return `403`, and replaying an identical `update_id` returns `{ ok: true, deduplicated: true }` without re-running bot handlers.
