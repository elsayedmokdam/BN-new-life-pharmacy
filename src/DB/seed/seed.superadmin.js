import dns from "node:dns";
dns.setServers(["8.8.8.8", "1.1.1.1"]);

import {
  SUPER_ADMIN_EMAIL,
  SUPER_ADMIN_NAME,
  SUPER_ADMIN_PASSWORD,
  assertConfig,
} from "../../config.js";
import { RoleEnum } from "../../common/enum/index.js";
import { hash } from "../../common/security/index.js";
import { connectDB, disconnectDB, syncIndexes } from "../connection.db.js";
import { SubscriptionPlanModel, UserModel } from "../models/index.js";
import { getPlatformSettings } from "../../modules/settings/settings.service.js";

const DEFAULT_PLANS = [
  {
    name: "Starter Pharmacy",
    code: "STARTER",
    description: "Single branch pharmacy management with POS, FEFO inventory & blind handover.",
    priceMinor: 150000,
    durationDays: 30,
    maxBranches: 1,
    maxStaff: 5,
    monthlyOcrQuota: 50,
    monthlyWhatsappQuota: 100,
    features: { ocr: true, whatsapp: true, multiBranchAnalytics: false },
  },
  {
    name: "Growth Chain",
    code: "GROWTH",
    description: "Multi-branch chain management up to 5 branches with AI OCR & analytics.",
    priceMinor: 400000,
    durationDays: 30,
    maxBranches: 5,
    maxStaff: 25,
    monthlyOcrQuota: 300,
    monthlyWhatsappQuota: 500,
    features: { ocr: true, whatsapp: true, multiBranchAnalytics: true },
  },
  {
    name: "Enterprise Network",
    code: "ENTERPRISE",
    description: "Unlimited-scale pharmacy chain package with high OCR and WhatsApp quotas.",
    priceMinor: 900000,
    durationDays: 30,
    maxBranches: 25,
    maxStaff: 150,
    monthlyOcrQuota: 2000,
    monthlyWhatsappQuota: 5000,
    features: { ocr: true, whatsapp: true, multiBranchAnalytics: true },
  },
];

const run = async () => {
  assertConfig();
  if (!SUPER_ADMIN_EMAIL || !SUPER_ADMIN_PASSWORD) {
    throw new Error("SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD are required");
  }
  if (SUPER_ADMIN_PASSWORD.length < 10) {
    throw new Error("SUPER_ADMIN_PASSWORD must be at least 10 characters");
  }

  await connectDB();
  await syncIndexes();
  await getPlatformSettings();

  const email = SUPER_ADMIN_EMAIL.toLowerCase();
  let superAdmin = await UserModel.findOne({ email });
  if (!superAdmin) {
    superAdmin = await UserModel.create({
      fullName: SUPER_ADMIN_NAME,
      email,
      passwordHash: await hash(SUPER_ADMIN_PASSWORD),
      role: RoleEnum.SUPER_ADMIN,
      ownerId: null,
    });
    console.log(
      `Super Admin ${email} created. Remove SUPER_ADMIN_PASSWORD from your env file now.`,
    );
  } else {
    console.log(`Super Admin ${email} already exists.`);
  }

  for (const plan of DEFAULT_PLANS) {
    await SubscriptionPlanModel.updateOne(
      { code: plan.code },
      { $setOnInsert: { ...plan, createdBy: superAdmin._id } },
      { upsert: true },
    );
  }
  console.log("Default subscription plans ensured.");

  await disconnectDB();
};

run().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
