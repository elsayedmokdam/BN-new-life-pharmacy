import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizeInternationalPhone,
  normalizeWhatsAppDigits,
} from "../src/modules/customer/phone.util.js";
import {
  buildAdminPlatformContactDto,
  buildPublicPlatformContactDto,
  normalizePlatformContactPatch,
} from "../src/modules/settings/platformContact.service.js";
import { updatePlatformContactSchema } from "../src/schema/settings/settings.schema.js";

describe("Phase A — Platform Contact Management", () => {
  it("normalizes Egyptian and international phone numbers and WhatsApp digits", () => {
    assert.equal(normalizeInternationalPhone("01012345678"), "+201012345678");
    assert.equal(normalizeInternationalPhone("0020 111-222-3334"), "+201112223334");
    assert.equal(normalizeInternationalPhone("+966 50 123 4567"), "+966501234567");
    assert.equal(normalizeInternationalPhone("123"), null);

    assert.equal(normalizeWhatsAppDigits("01012345678"), "201012345678");
    assert.equal(normalizeWhatsAppDigits("+971 50 555 0199"), "971505550199");
    assert.equal(normalizeWhatsAppDigits("12345"), null);
  });

  it("hides disabled channels and strips internal platform settings from public DTO", () => {
    const settingsDoc = {
      subscriptionGraceDays: 14,
      ocrGloballyEnabled: false,
      whatsappGloballyEnabled: false,
      platformContact: {
        primaryPhone: "01012345678",
        primaryPhoneEnabled: true,
        secondaryPhone: "01199998888",
        secondaryPhoneEnabled: false,
        whatsappNumber: "01012345678",
        whatsappEnabled: true,
        supportEmail: "support@newlife.eg",
        supportEmailEnabled: true,
        websiteUrl: "https://newlife.eg",
        websiteUrlEnabled: false,
        showOnSignInPage: true,
      },
    };

    const pub = buildPublicPlatformContactDto(settingsDoc);
    assert.equal(pub.hasAnyChannel, true);
    assert.equal(pub.channels.primaryPhone?.normalized, "+201012345678");
    assert.equal(pub.channels.primaryPhone?.href, "tel:+201012345678");
    assert.equal(pub.channels.secondaryPhone, undefined);
    assert.equal(pub.channels.whatsapp?.digits, "201012345678");
    assert.ok(pub.channels.whatsapp?.href?.startsWith("https://wa.me/201012345678"));
    assert.equal(pub.channels.supportEmail?.href, "mailto:support@newlife.eg");
    assert.equal(pub.channels.website, undefined);
    // Internal platform fields must NEVER leak
    assert.equal("subscriptionGraceDays" in pub, false);
    assert.equal("ocrGloballyEnabled" in pub, false);
  });

  it("respects showOnSignInPage=false for unauthenticated sign-in requests", () => {
    const settingsDoc = {
      platformContact: {
        primaryPhone: "01012345678",
        primaryPhoneEnabled: true,
        showOnSignInPage: false,
      },
    };
    const forSignIn = buildPublicPlatformContactDto(settingsDoc, { forSignIn: true });
    assert.equal(forSignIn.showOnSignInPage, false);
    assert.equal(forSignIn.hasAnyChannel, false);
    assert.deepEqual(forSignIn.channels, {});

    // Authenticated owners still see enabled channels
    const forOwner = buildPublicPlatformContactDto(settingsDoc, { forSignIn: false });
    assert.equal(forOwner.hasAnyChannel, true);
    assert.ok(forOwner.channels.primaryPhone);
  });

  it("validates platform contact update payload with Zod and normalizes numbers", () => {
    const schema = updatePlatformContactSchema();
    const parsed = schema.safeParse({
      body: {
        primaryPhone: "01012345678",
        whatsappNumber: "+20 101 234 5678",
        supportEmail: "Help@NewLife.EG",
        websiteUrl: "https://newlife.eg",
        showOnSignInPage: true,
      },
      headers: {},
    });
    assert.equal(parsed.success, true);
    assert.equal(parsed.data.body.supportEmail, "help@newlife.eg");

    const normalized = normalizePlatformContactPatch(parsed.data.body);
    assert.equal(normalized.primaryPhoneNormalized, "+201012345678");
    assert.equal(normalized.whatsappDigits, "201012345678");

    const badUrl = schema.safeParse({
      body: { websiteUrl: "javascript:alert(1)" },
      headers: {},
    });
    assert.equal(badUrl.success, false);

    const adminDto = buildAdminPlatformContactDto({});
    assert.equal(adminDto.showOnSignInPage, true);
  });
});
