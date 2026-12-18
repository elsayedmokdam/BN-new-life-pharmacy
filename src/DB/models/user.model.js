import mongoose from "mongoose";
import {
  LocaleCodeEnum,
  RoleEnum,
  ThemeEnum,
  UserStatusEnum,
} from "../../common/enum/index.js";
import { buildMongoosePermissionFields } from "../../common/permissions.catalog.js";

const staffPermissionsSchema = new mongoose.Schema(
  buildMongoosePermissionFields(),
  { _id: false },
);

const preferencesSchema = new mongoose.Schema(
  {
    language: {
      type: String,
      enum: Object.values(LocaleCodeEnum),
      default: LocaleCodeEnum.AR,
    },
    theme: {
      type: String,
      enum: Object.values(ThemeEnum),
      default: ThemeEnum.SYSTEM,
    },
  },
  { _id: false },
);

const userSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    phone: {
      type: String,
      trim: true,
      maxlength: 20,
    },
    passwordHash: { type: String, required: true, select: false },
    role: {
      type: String,
      enum: Object.values(RoleEnum),
      required: true,
    },
    // Multi-tenant isolation key:
    // - super_admin: null
    // - owner: self _id
    // - staff / branch_admin: parent owner's _id
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    status: {
      type: String,
      enum: Object.values(UserStatusEnum),
      default: UserStatusEnum.ACTIVE,
      required: true,
    },
    // Per-user optional Geofencing policy (applies to staff & branch_admin; controlled strictly by Owner):
    // - true:  Geofencing explicitly enforced for this user against their assigned branch(es)
    // - false: Geofencing explicitly disabled for this user (no location requirement; RBAC & branch isolation intact)
    // - null:  Backward-compatible legacy default (inherits branch.geofenceEnabled so existing users never lose protection)
    geofenceEnabled: {
      type: Boolean,
      default: null,
    },
    permissions: {
      type: staffPermissionsSchema,
      default: () => ({}),
    },
    preferences: {
      type: preferencesSchema,
      default: () => ({}),
    },
    mfaEnabled: { type: Boolean, default: false },
    failedLoginAttempts: { type: Number, default: 0 },
    lockedUntil: Date,
    lastLoginAt: Date,
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "users",
    timestamps: true,
    strict: true,
    strictQuery: true,
    optimisticConcurrency: true,
  },
);

userSchema.index({ role: 1, status: 1 });
userSchema.index({ ownerId: 1, role: 1, status: 1 });

export const UserModel =
  mongoose.models.users || mongoose.model("users", userSchema);
