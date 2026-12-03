import mongoose from "mongoose";

/** Runs `fn(session)` inside a MongoDB multi-document transaction (retried on transient errors). */
export const runInTransaction = async (fn) =>
  mongoose.connection.transaction(fn, {
    readConcern: { level: "snapshot" },
    writeConcern: { w: "majority" },
  });
