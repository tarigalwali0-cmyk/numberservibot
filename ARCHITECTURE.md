# Architecture Blueprint: numberservibot

## 1. Directory Structure
```
numberservibot/
├── .antigravity-context.json
├── ROADMAP.md
├── TASKS.md
├── ARCHITECTURE.md
├── requirements.txt
├── .env.example
├── config.py                  # Environment config & constants
├── database/
│   ├── __init__.py
│   ├── db.py                  # Database connection & async engine
│   └── models.py              # Schema definitions (Users, Orders, Deposits, Services)
├── middlewares/
│   ├── __init__.py
│   ├── auth_middleware.py     # User auto-registration & session
│   └── channel_check.py       # Mandatory channel subscription check
├── handlers/
│   ├── __init__.py
│   ├── user_handlers.py       # /start, Profile, Balance, Menu navigation
│   ├── deposit_handlers.py    # Deposit flow, screenshot upload
│   ├── services_handlers.py   # Catalog browsing & ordering
│   └── admin_handlers.py      # Admin control panel, approvals, broadcasts
├── services/
│   ├── __init__.py
│   ├── smm_service.py         # SMM API client connector
│   └── sms_service.py         # Virtual numbers API client
└── main.py                    # Application entrypoint & polling dispatcher
```

## 2. Database Schema
- **users**: `id` (INTEGER PK), `telegram_id` (BIGINT UNIQUE), `username` (VARCHAR), `first_name` (VARCHAR), `balance` (DECIMAL), `referred_by` (BIGINT), `is_banned` (BOOLEAN), `created_at` (DATETIME).
- **categories**: `id` (PK), `name` (VARCHAR), `icon` (VARCHAR), `is_active` (BOOLEAN).
- **services**: `id` (PK), `category_id` (FK), `name` (VARCHAR), `description` (TEXT), `price` (DECIMAL), `min_amount` (INT), `max_amount` (INT), `api_type` (VARCHAR), `api_service_id` (VARCHAR), `is_active` (BOOLEAN).
- **orders**: `id` (PK), `user_id` (FK), `service_id` (FK), `target_link` (VARCHAR), `quantity` (INT), `cost` (DECIMAL), `status` (VARCHAR: pending/processing/completed/cancelled), `external_order_id` (VARCHAR), `created_at` (DATETIME).
- **deposits**: `id` (PK), `user_id` (FK), `method` (VARCHAR), `amount` (DECIMAL), `receipt_file_id` (VARCHAR), `status` (VARCHAR: pending/approved/rejected), `admin_notes` (TEXT), `created_at` (DATETIME).
- **settings**: Key-Value table for channel username, maintenance mode, referral rewards, etc.

## 3. Security & Concurrency Controls
- **Balance Concurrency**: All balance modifications must be wrapped inside atomic transactions to prevent double-spending or race conditions.
- **Admin Verification**: Handlers checking `telegram_id == ADMIN_ID` before any privileged execution.
- **File & Media Handling**: Direct Telegram `file_id` caching for receipts without exposing local file system vulnerabilities.
