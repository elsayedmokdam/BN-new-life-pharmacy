// Append-only collections (ledger, histories, audit log): any update/delete through Mongoose is rejected.
export const immutableModel = (schema) => {
  const block = function () {
    throw new Error("This collection is immutable (append-only)");
  };
  [
    "updateOne",
    "updateMany",
    "findOneAndUpdate",
    "findOneAndReplace",
    "replaceOne",
    "deleteOne",
    "deleteMany",
    "findOneAndDelete",
  ].forEach((op) => schema.pre(op, block));
  schema.pre("save", function () {
    if (!this.isNew) block();
  });
};
