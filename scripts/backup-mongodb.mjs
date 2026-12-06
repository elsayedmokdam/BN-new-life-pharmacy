#!/usr/bin/env node
/**
 * Operational MongoDB Backup & Optional Scratch-Restore Verification Script.
 *
 * Usage:
 *   MONGODB_URI="mongodb+srv://..." node scripts/backup-mongodb.mjs --out ./backups
 *   MONGODB_URI="mongodb+srv://..." VERIFY_RESTORE_URI="mongodb://127.0.0.1:27017/newlife_restore_verify" \
 *     node scripts/backup-mongodb.mjs --out ./backups --verify-restore
 *
 * Prerequisites: MongoDB Database Tools (`mongodump`, `mongorestore`) installed in PATH.
 * NOTE: Never claim backups are restorable until `--verify-restore` passes against an isolated database.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outRoot = outIdx !== -1 && args[outIdx + 1] ? args[outIdx + 1] : "./backups";
const verifyRestore = args.includes("--verify-restore");

const uri = process.env.MONGODB_URI || process.env.DB_URI;
if (!uri) {
  console.error("ERROR: Set MONGODB_URI or DB_URI before running backup.");
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const archivePath = path.resolve(outRoot, `newlife-backup-${stamp}.archive.gz`);
mkdirSync(path.dirname(archivePath), { recursive: true });

console.log(`[backup] Starting mongodump -> ${archivePath}`);
execFileSync("mongodump", [`--uri=${uri}`, `--archive=${archivePath}`, "--gzip"], {
  stdio: "inherit",
});

const sizeBytes = statSync(archivePath).size;
console.log(`[backup] Completed archive (${sizeBytes} bytes): ${archivePath}`);

if (verifyRestore) {
  const verifyUri = process.env.VERIFY_RESTORE_URI;
  if (!verifyUri) {
    console.error("ERROR: --verify-restore requires VERIFY_RESTORE_URI pointing to an isolated scratch DB.");
    process.exit(1);
  }
  console.log("[backup] Running isolated restore verification into VERIFY_RESTORE_URI...");
  execFileSync(
    "mongorestore",
    [`--uri=${verifyUri}`, `--archive=${archivePath}`, "--gzip", "--drop"],
    { stdio: "inherit" },
  );
  console.log("[backup] Restore verification succeeded.");
}
