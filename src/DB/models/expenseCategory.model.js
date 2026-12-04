import mongoose from "mongoose";

const expenseCategorySchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    nameAr: { type: String, trim: true, maxlength: 80 },
    code: { type: String, trim: true, lowercase: true, maxlength: 40, default: null },
    isDefault: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
      required: true,
    },
  },
  {
    collection: "expense_categories",
    timestamps: true,
    strict: true,
  },
);

expenseCategorySchema.index({ ownerId: 1, name: 1 }, { unique: true });

export const ExpenseCategoryModel =
  mongoose.models.expense_categories ||
  mongoose.model("expense_categories", expenseCategorySchema);
