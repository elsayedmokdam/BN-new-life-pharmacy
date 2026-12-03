# Newlife Pharmacy — Backend API (`BN-new-life-pharmacy`)

Cloud-based, multi-tenant pharmacy management REST API built with **Node.js 20+ (ESM), Express 5, MongoDB (Mongoose), and Zod v4**.

> **Global Payment Constraint — Cash Only:** All sales, customer refunds, cash-drawer expenses, and manual subscription fee collections are strictly **Cash Only**. Electronic payments, cards, digital wallets, bank transfers, mixed payments, and payment gateways are rejected at validation and schema levels.

## Requirements
- Node.js `>= 20`
- MongoDB running as a **Replica Set** (`mongod --replSet rs0` + `rs.initiate()`) or **MongoDB Atlas** (required for multi-document ACID transactions across sales, returns, purchase approvals, shifts, and stock resets).

## Setup & Running
```bash
npm install
cp .env.example .env.development   # Fill DB_URI, SESSION_SECRET, SUPER_ADMIN_*
npm run seed:superadmin            # Creates initial Super Admin + default subscription plans
npm run start:dev                  # Starts API on http://localhost:3000
```
After running `seed:superadmin`, remove `SUPER_ADMIN_PASSWORD` from `.env.development`.

## Testing
```bash
# Pure unit + HTTP contract tests (no DB required)
node --test tests/accounting.unit.test.js tests/http-contract.test.js

# Full integration & security test suite (requires MongoDB Replica Set)
npm test
```

## Architecture
Preserves the modular monolith architecture:
- `src/main.js` — Startup lifecycle (config validation, DB connection, index sync, scheduler, HTTP listen)
- `src/app.js` — Express 5 app factory (`createApp`)
- `src/config.js` — Typed environment loader & fail-fast `assertConfig()`
- `src/common/` — Enums, `AppException` helpers, bcrypt/HMAC security, bilingual Zod validation (`Accept-Language: 0|1`), Luxon dates, pagination, rate limiter, activity/notification/mail/scheduler services
- `src/DB/` — Replica-set connection, 30+ Mongoose models (including `immutableModel` append-only guards for `audit_logs`, `stock_movements`, `stock_adjustments`, `shift_handovers`, `cash_transactions`, `sales_returns`, `subscription_cash_collections`), seed scripts
- `src/middleware/` — Opaque session auth, variadic RBAC, multi-tenant & branch access guards, configurable staff permissions, subscription status/quota guards, magic-byte file uploads, global error handler
- `src/modules/` — `accounting` (integer minor-unit math, WAC, FEFO, P&L), `authentication`, `owner`, `subscription`, `branch`, `staff`, `medicine`, `supplier`, `purchase`, `ocr` (Google Gemini Vision adapter), `inventory`, `sale` (cash-only POS + returns), `shift` (blind cash handover), `expense`, `dashboard`, `report` (unified JSON + Arabic RTL PDF + Excel), `notification`, `whatsapp` (Meta Cloud API adapter), `activityLog`, `settings`, `file`

## API Areas
- `/auth/*` — Unified login (optional MFA OTP), password reset, sessions, login history, profile
- `/owners/*` — Super Admin owner CRUD & cascading deactivation
- `/subscriptions/*` — Plans, owner subscriptions, cash-only fee collection receipts (`SUB-RCP-*`)
- `/branches/*`, `/staff/*` — Multi-branch management, M:N staff-branch assignments, customizable permissions
- `/medicines/*`, `/suppliers/*` — Hybrid catalog, alternative barcodes, fast `/medicines/lookup`
- `/ocr/jobs`, `/purchases/*`, `/files/*` — AI OCR extraction & manual purchase approval workflow
- `/inventory/*` — Branch stock, FEFO batches, cross-branch availability, adjustments, owner-only stock reset, low-stock/expiry/dead-stock alerts
- `/sales/*`, `/sales/returns` — Cash-only POS & full/partial returns
- `/shifts/*` — Shift open, cash movements, **Blind Cash Handover**, owner-only reconciliation
- `/expenses/*` — Cash-only operating expenses & categories
- `/dashboard/{admin,owner,staff}`, `/reports/*`, `/reports/export/{pdf,excel}`
- `/notifications/*`, `/whatsapp/*`, `/activity-logs`, `/settings/{platform,business,inventory}`
