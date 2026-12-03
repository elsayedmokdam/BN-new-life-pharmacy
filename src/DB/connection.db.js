import mongoose from "mongoose";
import { DB_URI } from "../config.js";
import * as models from "./models/index.js";

export const connectDB = async () => {
  await mongoose.connect(DB_URI);
  console.log("Database Connected Successfully ✅");

  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid") {
    throw new Error(
      "MongoDB must run as a replica set (or Atlas): financial operations use multi-document transactions. See README.",
    );
  }
};

export const syncIndexes = async () => {
  await Promise.all(
    Object.values(models)
      .filter((m) => typeof m?.syncIndexes === "function")
      .map((m) => m.syncIndexes()),
  );
};

export const disconnectDB = () => mongoose.disconnect();
