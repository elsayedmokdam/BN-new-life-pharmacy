import bcrypt from "bcrypt";

export const hash = async (plainText, rounds = 12) =>
  bcrypt.hash(plainText, await bcrypt.genSalt(rounds));

export const compare = async (plainText, cipherText) =>
  bcrypt.compare(plainText, cipherText);
