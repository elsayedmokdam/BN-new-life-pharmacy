import { ActivityLogModel } from "../../DB/models/index.js";

/** Appends an immutable audit record. Pass `session` to make it part of an ACID transaction. */
export const logActivity = async ({
  userId,
  ownerId = null,
  branchId = null,
  action,
  entityType,
  entityId,
  oldValues,
  newValues,
  reason,
  ip,
  userAgent,
  session,
}) => {
  await ActivityLogModel.create(
    [
      {
        userId,
        ownerId,
        branchId,
        action,
        entityType,
        entityId,
        oldValues,
        newValues,
        reason,
        ipAddress: ip,
        userAgent,
      },
    ],
    session ? { session } : {},
  );
};
