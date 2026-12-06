# New Life Pharmacy — Backup, Recovery & Production Readiness Runbook

## 1. Recovery Objectives
- **RPO (Recovery Point Objective):** ≤ 24 hours (daily automated snapshots) — or ≤ 5 minutes if MongoDB Atlas Continuous Cloud Backup (Oplog PITR) is enabled.
- **RTO (Recovery Time Objective):** ≤ 2 hours for full database + private storage restore.

## 2. Automated Database Backups
1. Enable **MongoDB Atlas Automated Snapshots** (daily + weekly retention, encrypted at rest, separate region copy) OR schedule `scripts/backup-mongodb.mjs` via cron/systemd/Windows Task Scheduler:
   ```bash
   MONGODB_URI="<readonly-backup-uri>" node scripts/backup-mongodb.mjs --out /var/backups/newlife
   ```
2. Encrypt off-site backup archives (e.g., S3 SSE-KMS or GPG) with at least **30 days daily / 12 weeks weekly** retention.

## 3. Private File Storage (`storage/`) Backups
- Back up private uploaded files (`storage/` — subscription cash vouchers, purchase invoices, pharmacy logos, support attachments) on the same daily schedule as MongoDB.
- Patient prescription images follow the 30-day privacy retention purge policy (`purgeExpiredPrescriptionImages`) and must be excluded or aligned with legal retention rules.

## 4. Mandatory Restore Verification Procedure
> **IMPORTANT:** Backups are **not** considered restorable until a restore test succeeds in an isolated scratch database.

Run monthly or before major releases:
```bash
MONGODB_URI="<source-uri>" \
VERIFY_RESTORE_URI="mongodb://127.0.0.1:27017/newlife_restore_verify" \
node scripts/backup-mongodb.mjs --out /tmp/newlife-verify --verify-restore
```
Verify after restore:
- Collection counts match (`users`, `subscriptions`, `sales_invoices`, `purchase_invoices`, `supplier_ledgers`, `audit_logs`).
- Append-only ledger integrity (`audit_logs`, `supplier_ledgers`, `stock_movements`).
- Application boots and `/health/ready` returns `200 OK`.

## 5. Multi-Instance Scaling Notes
- **Scheduler Locks:** Cluster-safe via `SchedulerLockModel` MongoDB leases.
- **Rate Limiting:** Default `express-rate-limit` uses in-memory storage; for multi-node deployments behind a load balancer, configure `rate-limit-redis` via `options.store` in `src/common/utils/limiter.js`.
- **Health Probes:** Use `GET /health` for liveness and `GET /health/ready` for readiness (DB ping).
