import {
  ExpenseCategoryModel,
  NotificationSettingModel,
  SettingModel,
} from "../../DB/models/index.js";

const DEFAULT_EXPENSE_CATEGORIES = [
  { name: "Rent", nameAr: "الإيجار", code: "rent", isDefault: true },
  { name: "Salaries", nameAr: "الرواتب", code: "salaries", isDefault: true },
  { name: "Electricity", nameAr: "الكهرباء", code: "electricity", isDefault: true },
  { name: "Water", nameAr: "المياه", code: "water", isDefault: true },
  { name: "Internet", nameAr: "الإنترنت", code: "internet", isDefault: true },
  { name: "Maintenance", nameAr: "الصيانة", code: "maintenance", isDefault: true },
  { name: "Operational", nameAr: "مصروفات تشغيلية", code: "operational", isDefault: true },
  { name: "Other", nameAr: "أخرى", code: "other", isDefault: true },
];

export const getPlatformSettings = async ({ session } = {}) => {
  let doc = await SettingModel.findOne({ scope: "platform", ownerId: null })
    .session(session ?? null)
    .lean();
  if (!doc) {
    try {
      await SettingModel.create(
        [{ scope: "platform", ownerId: null }],
        session ? { session } : {},
      );
    } catch (e) {
      if (e.code !== 11000) throw e;
    }
    doc = await SettingModel.findOne({ scope: "platform", ownerId: null })
      .session(session ?? null)
      .lean();
  }
  return doc;
};

export const getTenantSettings = async (ownerId, { session } = {}) => {
  let doc = await SettingModel.findOne({ scope: "tenant", ownerId })
    .session(session ?? null)
    .lean();
  if (!doc) {
    try {
      await SettingModel.create(
        [{ scope: "tenant", ownerId }],
        session ? { session } : {},
      );
    } catch (e) {
      if (e.code !== 11000) throw e;
    }
    doc = await SettingModel.findOne({ scope: "tenant", ownerId })
      .session(session ?? null)
      .lean();
  }
  return doc;
};

export const bootstrapTenantDefaults = async ({
  ownerId,
  businessName,
  session,
}) => {
  await SettingModel.create(
    [
      {
        scope: "tenant",
        ownerId,
        ...(businessName ? { businessName } : {}),
      },
    ],
    session ? { session } : {},
  );
  await NotificationSettingModel.create(
    [{ ownerId }],
    session ? { session } : {},
  );
  await ExpenseCategoryModel.create(
    DEFAULT_EXPENSE_CATEGORIES.map((c) => ({ ...c, ownerId })),
    session ? { session, ordered: true } : { ordered: true },
  );
};
