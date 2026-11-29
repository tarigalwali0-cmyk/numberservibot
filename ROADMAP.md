# Roadmap: Digital Services & SMM Telegram Bot (numberservibot)

## Vision
Build a resilient, production-ready Telegram Bot replicating the core architecture of `plluspro` and `vwlbot`, featuring:
- Interactive user menus for Services, Virtual Numbers, Social Media SMM, and Gaming top-ups.
- Internal Wallet System with balance management, transactions ledger, and proof-of-payment receipts.
- Admin Panel embedded in the bot for managing users, approving deposits, broadcasting messages, and editing prices.
- Extensible API Integration Layer to seamlessly plug in SMM Panels, SMS OTP providers (5sim, SMS-Activate), and payment gateways.
- Channel Membership Verification (Force Join / الاشتراك الإجباري) to drive channel growth.
- Referral & Affiliate Tracking with deep-linking `/start ref_<code>`.

## Phases
- [x] **Phase 0: Environment & Verification**
  - Verify Telegram Bot API token (`@numberservibot`) & Admin ID (`1790537848`).
  - Initialize project structure, architecture blueprints, and task tracking.
- [/] **Phase 1: Core Engine & Database Layer**
  - SQLite/Async database schema: Users, Wallets, Transactions, Services, Orders, and Settings.
  - Asynchronous Bot Engine with clean modular routing (Handlers, Middleware, Services).
  - Force Channel Subscription Middleware (using Channel `1006030566028`).
- [ ] **Phase 2: User Features & UI Flows**
  - Main Dashboard (Profile, Balance, My Orders, Services Menu).
  - Deep-link Referral System (`/start ref_<user_id>`).
  - Manual Deposit Flow (select payment method, send transfer screenshot, queue for admin approval).
- [ ] **Phase 3: Admin Dashboard (In-Bot Control Panel)**
  - Review & Approve/Reject Deposit Requests with instant balance crediting and user notifications.
  - User Management (Ban/Unban, Manual Balance Adjustment, User Lookup).
  - Broadcast Announcements (text, photos, buttons) to all active bot users.
  - Service Catalog Management.
- [ ] **Phase 4: External Providers Integration Layer**
  - SMM Panel Reseller API Connector (Standard v2 protocol: order, status, balance).
  - SMS Virtual Numbers API Connector (Rent number, poll for SMS OTP code, auto-refund on timeout).
- [ ] **Phase 5: Production Deployment & Daemonization**
  - Error logging, rate limiting, security hardening against race conditions.
  - Local service runner / persistent background process.
