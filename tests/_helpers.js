import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { connectDB, disconnectDB, syncIndexes } from "../src/DB/connection.db.js";
import { hash } from "../src/common/security/index.js";
import { RoleEnum } from "../src/common/enum/index.js";
import { mailOutbox } from "../src/common/services/mail.service.js";
import { UserModel } from "../src/DB/models/index.js";
import { getPlatformSettings } from "../src/modules/settings/settings.service.js";

export const PASSWORD = "Str0ng!Passw0rd";
export const app = createApp();
export const api = () => request(app);

export const setupDb = async () => {
  await connectDB();
  await mongoose.connection.dropDatabase();
  await syncIndexes();
  await getPlatformSettings();
};

export const teardownDb = async () => disconnectDB();

export const createSuperAdmin = async (
  email = "superadmin@newlife.test",
  password = PASSWORD,
) =>
  UserModel.create({
    fullName: "Platform Super Admin",
    email,
    role: RoleEnum.SUPER_ADMIN,
    ownerId: null,
    passwordHash: await hash(password, 4),
  });

export const lastOtp = () => {
  const mail = mailOutbox[mailOutbox.length - 1];
  return /(\d{6})/.exec(mail.text)[1];
};

export const loginAs = async (email, password = PASSWORD) => {
  const res = await api().post("/auth/login").send({ email, password });
  if (res.status !== 200) {
    throw new Error(`login failed ${res.status} ${JSON.stringify(res.body)}`);
  }
  if (res.body.data.mfaRequired) {
    const v = await api()
      .post("/auth/verify-otp")
      .send({ challengeId: res.body.data.challengeId, otp: lastOtp() });
    if (v.status !== 200) {
      throw new Error(`otp failed ${v.status} ${JSON.stringify(v.body)}`);
    }
    return v.body.data.access_token;
  }
  return res.body.data.access_token;
};

export const authed = (token) => ({
  get: (u) => api().get(u).set("Authorization", `Bearer ${token}`),
  post: (u) => api().post(u).set("Authorization", `Bearer ${token}`),
  patch: (u) => api().patch(u).set("Authorization", `Bearer ${token}`),
  delete: (u) => api().delete(u).set("Authorization", `Bearer ${token}`),
});
