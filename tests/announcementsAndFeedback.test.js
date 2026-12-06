import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AnnouncementStatusEnum,
  AnnouncementTargetScopeEnum,
} from "../src/common/enum/index.js";
import { announcementMatchesTenant } from "../src/modules/announcement/announcement.service.js";
import { serializeFeedbackForOwner } from "../src/modules/feedback/feedback.service.js";

describe("Phase E — Platform Announcements & Feedback", () => {
  it("matches announcements by schedule window and targetScope (all, plans, owners)", () => {
    const now = new Date("2026-12-06T12:00:00Z");
    const base = {
      status: AnnouncementStatusEnum.PUBLISHED,
      publishAt: new Date("2026-12-01T00:00:00Z"),
      expiresAt: new Date("2026-12-31T23:59:59Z"),
      targetScope: AnnouncementTargetScopeEnum.ALL,
      targetPlanIds: [],
      targetOwnerIds: [],
    };

    assert.equal(
      announcementMatchesTenant(base, { ownerId: "o1", planId: "p1", now }),
      true,
    );
    assert.equal(
      announcementMatchesTenant(
        { ...base, status: AnnouncementStatusEnum.DRAFT },
        { ownerId: "o1", planId: "p1", now },
      ),
      false,
    );
    assert.equal(
      announcementMatchesTenant(
        { ...base, publishAt: new Date("2026-12-10T00:00:00Z") },
        { ownerId: "o1", planId: "p1", now },
      ),
      false,
    );
    assert.equal(
      announcementMatchesTenant(
        { ...base, expiresAt: new Date("2026-12-05T00:00:00Z") },
        { ownerId: "o1", planId: "p1", now },
      ),
      false,
    );
    assert.equal(
      announcementMatchesTenant(
        {
          ...base,
          targetScope: AnnouncementTargetScopeEnum.PLANS,
          targetPlanIds: ["p2"],
        },
        { ownerId: "o1", planId: "p1", now },
      ),
      false,
    );
    assert.equal(
      announcementMatchesTenant(
        {
          ...base,
          targetScope: AnnouncementTargetScopeEnum.PLANS,
          targetPlanIds: ["p1", "p2"],
        },
        { ownerId: "o1", planId: "p1", now },
      ),
      true,
    );
    assert.equal(
      announcementMatchesTenant(
        {
          ...base,
          targetScope: AnnouncementTargetScopeEnum.OWNERS,
          targetOwnerIds: ["o1"],
        },
        { ownerId: "o1", planId: "p1", now },
      ),
      true,
    );
  });

  it("strips internalNotes and reviewedBy from Owner feedback responses", () => {
    const raw = {
      _id: "f1",
      referenceNumber: "FDB-000001",
      title: "Add insurance claim export",
      status: "planned",
      internalNotes: [{ note: "Q2 roadmap candidate" }],
      reviewedBy: "admin1",
      adminResponse: "Thank you, this is now planned.",
    };
    const ownerDto = serializeFeedbackForOwner(raw);
    assert.equal("internalNotes" in ownerDto, false);
    assert.equal("reviewedBy" in ownerDto, false);
    assert.equal(ownerDto.adminResponse, "Thank you, this is now planned.");
  });
});
