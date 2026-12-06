import mongoose from "mongoose";

const counterSchema = new mongoose.Schema(
  { _id: String, seq: { type: Number, default: 0 } },
  { collection: "counters" },
);
export const CounterModel =
  mongoose.models.counters || mongoose.model("counters", counterSchema);

/** Atomic sequence (used for transaction numbers). Gaps are possible if a request fails, duplicates are not. */
export const nextSequence = async (name, session) => {
  const query = CounterModel.findOneAndUpdate(
    { _id: name },
    { $inc: { seq: 1 } },
    { upsert: true, new: true },
  );
  if (session) query.session(session);
  const doc = await query;
  return doc.seq;
};
