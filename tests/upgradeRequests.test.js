import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ACTIVE_UPGRADE_REQUEST_STATUSES,
  UpgradeRequestStatusEnum,
} from "../src/common/enum/index.js";
import { SubscriptionUpgradeRequestModel } from "../src/DB/models/subscriptionUpgradeRequest.model.js";
import {
  isUpgradeStatusTransitionAllowed,
  OWNER_CANCELLABLE_STATUSES,
  serializeUpgradeRequestForOwner,
} from "../src/modules/upgradeRequest/upgradeRequest.service.js";
import { createUpgradeRequestSchema } from "../src/schema/upgradeRequest/upgradeRequest.schema.js";

describe("Phase B — Subscription Upgrade Requests", () => {
  it("defines unique partial index enforcing at most ONE active request per Owner across all plans", () => {
    const indexes = SubscriptionUpgradeRequestModel.schema.indexes();
    const activeUnique = indexes.find(
      ([fields, opts]) =>
        fields.ownerId === 1 &&
        opts?.unique === true &&
        opts?.name === "uniq_active_upgrade_request_per_owner",
    );
    assert.ok(activeUnique, "Missing unique partial index on ownerId");
    assert.deepEqual(
      activeUnique[1].partialFilterExpression,
      { status: { $in: ACTIVE_UPGRADE_REQUEST_STATUSES } },
    );
  });

  it("strips internalNotes and assignedAdminId from Owner-serialized upgrade requests", () => {
    const raw = {
      _id: "65f000000000000000000001",
      referenceNumber: "UPG-000001",
      status: UpgradeRequestStatusEnum.NEGOTIATING,
      assignedAdminId: "65f000000000000000000099",
      internalNotes: [
        { note: "Private sales margin note", authorId: "65f000000000000000000099" },
      ],
      ownerVisibleNote: "We will call you at 3 PM",
      statusHistory: [
        {
          fromStatus: "pending",
          toStatus: "contacted",
          changedBy: "65f000000000000000000099",
          note: "Internal reason",
          changedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ],
    };

    const ownerDto = serializeUpgradeRequestForOwner(raw);
    assert.equal("internalNotes" in ownerDto, false);
    assert.equal("assignedAdminId" in ownerDto, false);
    assert.equal(ownerDto.ownerVisibleNote, "We will call you at 3 PM");
    assert.equal("note" in ownerDto.statusHistory[0], false);
    assert.equal("changedBy" in ownerDto.statusHistory[0], false);
  });

  it("enforces valid status transitions and prevents mutating terminal states", () => {
    assert.equal(
      isUpgradeStatusTransitionAllowed(
        UpgradeRequestStatusEnum.PENDING,
        UpgradeRequestStatusEnum.CONTACTED,
      ),
      true,
    );
    assert.equal(
      isUpgradeStatusTransitionAllowed(
        UpgradeRequestStatusEnum.APPROVED,
        UpgradeRequestStatusEnum.COMPLETED,
      ),
      true,
    );
    assert.equal(
      isUpgradeStatusTransitionAllowed(
        UpgradeRequestStatusEnum.COMPLETED,
        UpgradeRequestStatusEnum.PENDING,
      ),
      false,
    );
    assert.equal(
      isUpgradeStatusTransitionAllowed(
        UpgradeRequestStatusEnum.CANCELLED,
        UpgradeRequestStatusEnum.APPROVED,
      ),
      false,
    );
    assert.equal(
      OWNER_CANCELLABLE_STATUSES.includes(UpgradeRequestStatusEnum.COMPLETED),
      false,
    );
  });

  it("validates createUpgradeRequestSchema with strict body checking", () => {
    const schema = createUpgradeRequestSchema();
    const ok = schema.safeParse({
      body: {
        requestedPlanId: "65f000000000000000000010",
        requestedDurationDays: 365,
        preferredContactMethod: "whatsapp",
        preferredContactValue: "+201012345678",
        preferredContactTime: "Afternoons",
        ownerMessage: "Interested in annual Pro plan",
      },
      headers: {},
    });
    assert.equal(ok.success, true);

    // Client must NOT be allowed to spoof ownerId or status
    const spoofed = schema.safeParse({
      body: {
        requestedPlanId: "65f000000000000000000010",
        preferredContactMethod: "phone",
        ownerId: "65f000000000000000000099",
        status: "completed",
      },
      headers: {},
    });
    assert.equal(spoofed.success, false);
  });
});
