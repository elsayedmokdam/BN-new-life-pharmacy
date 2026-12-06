import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RoleEnum } from "../src/common/enum/index.js";
import { listHelpArticles } from "../src/modules/support/help.service.js";
import { serializeTicketForOwner } from "../src/modules/support/support.service.js";
import {
  adminReplyTicketSchema,
  createSupportTicketSchema,
} from "../src/schema/support/support.schema.js";

describe("Phase D — Help Center & Support Tickets", () => {
  it("searches bilingual Help Center articles in both English and Arabic", async () => {
    const all = await listHelpArticles();
    assert.ok(all.version);
    assert.ok(all.count >= 5);

    const arSearch = await listHelpArticles({ q: "روشتة" });
    assert.ok(arSearch.count >= 1);
    assert.equal(arSearch.data[0].id, "ai-prescription-profitability");

    const catSearch = await listHelpArticles({ category: "billing_subscription" });
    assert.ok(catSearch.count >= 1);
  });

  it("strips internal admin messages and assignedAdminId from Owner ticket responses", () => {
    const ticket = {
      _id: "65f000000000000000000022",
      ticketNumber: "TKT-000001",
      assignedAdminId: "65f000000000000000000099",
      messages: [
        {
          _id: "m1",
          senderRole: RoleEnum.OWNER,
          senderName: "Dr. Ahmed",
          body: "POS barcode issue",
          isInternal: false,
          attachmentFileIds: [],
          createdAt: new Date(),
        },
        {
          _id: "m2",
          senderRole: RoleEnum.SUPER_ADMIN,
          senderName: "Admin Secret",
          body: "INTERNAL: Check tenant DB",
          isInternal: true,
          attachmentFileIds: [],
          createdAt: new Date(),
        },
        {
          _id: "m3",
          senderRole: RoleEnum.SUPER_ADMIN,
          senderName: "Admin Real Name",
          body: "Please retry now.",
          isInternal: false,
          attachmentFileIds: [],
          createdAt: new Date(),
        },
      ],
    };

    const ownerView = serializeTicketForOwner(ticket);
    assert.equal("assignedAdminId" in ownerView, false);
    assert.equal(ownerView.messages.length, 2);
    assert.equal(ownerView.messages.some((m) => m.body.includes("INTERNAL")), false);
    assert.equal(ownerView.messages[1].senderName, "Platform Support");
  });

  it("validates support ticket creation and admin reply schemas strictly", () => {
    const createOk = createSupportTicketSchema().safeParse({
      body: {
        subject: "Barcode scanner not opening",
        category: "technical",
        priority: "high",
        message: "When I click scan in purchases nothing happens.",
      },
      headers: {},
    });
    assert.equal(createOk.success, true);

    const spoofed = createSupportTicketSchema().safeParse({
      body: {
        subject: "Spoof",
        message: "Trying to inject ownerId",
        ownerId: "65f000000000000000000001",
      },
      headers: {},
    });
    assert.equal(spoofed.success, false);

    const adminReply = adminReplyTicketSchema().safeParse({
      params: { id: "65f000000000000000000022" },
      body: { message: "Internal triage note", isInternal: "true" },
      headers: {},
    });
    assert.equal(adminReply.success, true);
    assert.equal(adminReply.data.body.isInternal, true);
  });
});
