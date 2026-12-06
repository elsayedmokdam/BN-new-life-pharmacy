import test from "node:test";
import assert from "node:assert/strict";
import {
  PlatformServiceCategoryEnum,
  PlatformServicePlacementEnum,
  PlatformServicePricingModeEnum,
  ServiceRequestSourceEnum,
  ServiceRequestStatusEnum,
} from "../src/common/enum/index.js";
import {
  ALLOWED_SERVICE_REQUEST_TRANSITIONS,
  OWNER_CANCELLABLE_SERVICE_STATUSES,
  buildServiceSnapshot,
  canTransitionServiceRequestStatus,
  serializePublicService,
  serializeServiceRequestForOwner,
  slugifyServiceName,
  validateServicePricing,
} from "../src/modules/platformService/platformService.helper.js";
import {
  adminCreateServiceSchema,
  adminInternalNoteSchema,
  adminUpdateServiceRequestSchema,
  createOwnerServiceRequestSchema,
  createPublicServiceLeadSchema,
} from "../src/schema/platformService/platformService.schema.js";

test("Platform Services — pricing validation covers all 5 pricing modes safely", () => {
  const fixed = validateServicePricing({
    pricingMode: PlatformServicePricingModeEnum.FIXED,
    priceMinor: 250000,
  });
  assert.deepEqual(fixed, {
    priceMinor: 250000,
    minPriceMinor: null,
    maxPriceMinor: null,
  });

  const startingFrom = validateServicePricing({
    pricingMode: PlatformServicePricingModeEnum.STARTING_FROM,
    priceMinor: 95000,
  });
  assert.equal(startingFrom.priceMinor, 95000);

  const range = validateServicePricing({
    pricingMode: PlatformServicePricingModeEnum.PRICE_RANGE,
    minPriceMinor: 100000,
    maxPriceMinor: 250000,
  });
  assert.deepEqual(range, {
    priceMinor: null,
    minPriceMinor: 100000,
    maxPriceMinor: 250000,
  });

  const custom = validateServicePricing({
    pricingMode: PlatformServicePricingModeEnum.CUSTOM_QUOTATION,
    priceMinor: 999,
  });
  assert.deepEqual(custom, {
    priceMinor: null,
    minPriceMinor: null,
    maxPriceMinor: null,
  });

  const free = validateServicePricing({
    pricingMode: PlatformServicePricingModeEnum.FREE,
  });
  assert.deepEqual(free, {
    priceMinor: 0,
    minPriceMinor: null,
    maxPriceMinor: null,
  });

  // Invalid cases must throw
  assert.throws(
    () =>
      validateServicePricing({
        pricingMode: PlatformServicePricingModeEnum.FIXED,
        priceMinor: null,
      }),
    /priceMinor is required/i,
  );
  assert.throws(
    () =>
      validateServicePricing({
        pricingMode: PlatformServicePricingModeEnum.PRICE_RANGE,
        minPriceMinor: 50000,
        maxPriceMinor: 40000,
      }),
    /maxPriceMinor must be greater/i,
  );
});

test("Platform Services — status transitions enforce valid workflow and terminal lock", () => {
  assert.equal(
    canTransitionServiceRequestStatus(
      ServiceRequestStatusEnum.NEW_REQUEST,
      ServiceRequestStatusEnum.UNDER_REVIEW,
    ),
    true,
  );
  assert.equal(
    canTransitionServiceRequestStatus(
      ServiceRequestStatusEnum.QUOTATION_SENT,
      ServiceRequestStatusEnum.APPROVED,
    ),
    true,
  );
  assert.equal(
    canTransitionServiceRequestStatus(
      ServiceRequestStatusEnum.IN_PROGRESS,
      ServiceRequestStatusEnum.COMPLETED,
    ),
    true,
  );

  // Terminal states cannot transition elsewhere
  assert.equal(
    canTransitionServiceRequestStatus(
      ServiceRequestStatusEnum.COMPLETED,
      ServiceRequestStatusEnum.IN_PROGRESS,
    ),
    false,
  );
  assert.equal(
    canTransitionServiceRequestStatus(
      ServiceRequestStatusEnum.CANCELLED,
      ServiceRequestStatusEnum.NEW_REQUEST,
    ),
    false,
  );
  assert.equal(
    canTransitionServiceRequestStatus(
      ServiceRequestStatusEnum.REJECTED,
      ServiceRequestStatusEnum.APPROVED,
    ),
    false,
  );

  // Idempotent no-op transition is allowed
  assert.equal(
    canTransitionServiceRequestStatus(
      ServiceRequestStatusEnum.COMPLETED,
      ServiceRequestStatusEnum.COMPLETED,
    ),
    true,
  );

  assert.equal(
    ALLOWED_SERVICE_REQUEST_TRANSITIONS[ServiceRequestStatusEnum.COMPLETED].length,
    0,
  );
});

test("Platform Services — owner cancellable statuses exclude approved/in_progress/completed", () => {
  assert.equal(
    OWNER_CANCELLABLE_SERVICE_STATUSES.has(ServiceRequestStatusEnum.NEW_REQUEST),
    true,
  );
  assert.equal(
    OWNER_CANCELLABLE_SERVICE_STATUSES.has(ServiceRequestStatusEnum.QUOTATION_SENT),
    true,
  );
  assert.equal(
    OWNER_CANCELLABLE_SERVICE_STATUSES.has(ServiceRequestStatusEnum.IN_PROGRESS),
    false,
  );
  assert.equal(
    OWNER_CANCELLABLE_SERVICE_STATUSES.has(ServiceRequestStatusEnum.COMPLETED),
    false,
  );
});

test("Platform Services — serializeServiceRequestForOwner strictly strips internal notes, private admin fields, and unshared quotes", () => {
  const rawDoc = {
    _id: "65f000000000000000000001",
    requestNumber: "SRV-2026-00012",
    source: ServiceRequestSourceEnum.AUTHENTICATED_OWNER,
    ownerId: "65f000000000000000000002",
    ownerNameSnapshot: "Dr. Karim",
    pharmacyNameSnapshot: "Al-Shifa Pharmacy",
    branchId: "65f000000000000000000003",
    branchNameSnapshot: "Main Branch",
    items: [
      {
        serviceId: "65f000000000000000000004",
        quantity: 2,
        notes: "Entrance + backroom",
        serviceSnapshot: buildServiceSnapshot({
          nameEn: "CCTV Camera Installation",
          nameAr: "تركيب كاميرات مراقبة",
          shortDescriptionEn: "Full HD security camera setup",
          shortDescriptionAr: "تركيب كاميرات مراقبة عالية الدقة",
          category: PlatformServiceCategoryEnum.INSTALLATION_MAINTENANCE,
          pricingMode: PlatformServicePricingModeEnum.STARTING_FROM,
          priceMinor: 450000,
          currency: "EGP",
        }),
      },
    ],
    status: ServiceRequestStatusEnum.UNDER_REVIEW,
    assignedAdminId: "65f000000000000000000099",
    followUpDate: "2026-12-10T10:00:00.000Z",
    communicationOutcome: "Owner asked for 20% discount — private",
    quotedPriceMinor: 850000,
    quotationNotes: "Draft internal quote not yet shared",
    quotationSharedAt: null,
    finalAgreedPriceMinor: 800000,
    internalNotes: [
      {
        _id: "n1",
        note: "TOP SECRET margin calculation",
        createdBy: "65f000000000000000000099",
      },
    ],
    activities: [
      {
        _id: "a1",
        action: "created",
        message: "Request submitted",
        isInternal: false,
        createdAt: "2026-12-06T10:00:00.000Z",
      },
      {
        _id: "a2",
        action: "internal_note",
        message: "SUPER ADMIN ONLY PRIVATE COMMENT",
        isInternal: true,
        createdAt: "2026-12-06T11:00:00.000Z",
      },
    ],
    createdAt: "2026-12-06T10:00:00.000Z",
    updatedAt: "2026-12-06T11:00:00.000Z",
  };

  const ownerView = serializeServiceRequestForOwner(rawDoc);
  assert.equal("internalNotes" in ownerView, false);
  assert.equal("communicationOutcome" in ownerView, false);
  assert.equal("followUpDate" in ownerView, false);
  assert.equal("assignedAdminId" in ownerView, false);

  // Unshared quotation MUST NOT leak to owner
  assert.equal(ownerView.quotedPriceMinor, null);
  assert.equal(ownerView.quotationNotes, "");
  assert.equal(ownerView.finalAgreedPriceMinor, null);

  // Internal activity entries MUST be filtered out
  assert.equal(ownerView.activities.length, 1);
  assert.equal(ownerView.activities[0].action, "created");

  // Once quotation is explicitly shared, owner sees it
  const sharedView = serializeServiceRequestForOwner({
    ...rawDoc,
    quotationSharedAt: "2026-12-06T12:00:00.000Z",
  });
  assert.equal(sharedView.quotedPriceMinor, 850000);
  assert.equal(sharedView.quotationNotes, "Draft internal quote not yet shared");
  assert.equal(sharedView.finalAgreedPriceMinor, 800000);
});

test("Platform Services — serializePublicService strips admin/internal fields", () => {
  const pub = serializePublicService({
    _id: "65f000000000000000000010",
    slug: "pharmacy-bags-printing",
    nameEn: "Pharmacy Bags Printing",
    nameAr: "طباعة شنط صيدلية",
    shortDescriptionEn: "Custom branded pharmacy bags",
    shortDescriptionAr: "طباعة شنط الصيدلية بهويتك",
    category: PlatformServiceCategoryEnum.PRINTING_BRANDING,
    pricingMode: PlatformServicePricingModeEnum.PRICE_RANGE,
    minPriceMinor: 120000,
    maxPriceMinor: 350000,
    currency: "EGP",
    displayPlacements: [PlatformServicePlacementEnum.OWNER_LOGIN_PAGE],
    createdBy: "65f000000000000000000099",
    updatedBy: "65f000000000000000000099",
    isArchived: false,
  });

  assert.equal("createdBy" in pub, false);
  assert.equal("updatedBy" in pub, false);
  assert.equal("isArchived" in pub, false);
  assert.equal(pub.slug, "pharmacy-bags-printing");
  assert.equal(slugifyServiceName("  CCTV & POS Hardware!! "), "cctv-pos-hardware");
});

test("Platform Services — Zod schemas validate admin, owner, and public lead payloads", () => {
  const validAdminService = adminCreateServiceSchema().safeParse({
    body: {
      nameEn: "Barcode Scanner Bundle",
      nameAr: "باقة قارئ باركود",
      shortDescriptionEn: "2D wireless barcode scanner with stand",
      shortDescriptionAr: "قارئ باركود لاسلكي ثنائي الأبعاد مع حامل",
      category: PlatformServiceCategoryEnum.HARDWARE_EQUIPMENT,
      pricingMode: PlatformServicePricingModeEnum.FIXED,
      priceMinor: 185000,
      displayPlacements: JSON.stringify([
        PlatformServicePlacementEnum.OWNER_SERVICES_PAGE,
        PlatformServicePlacementEnum.OWNER_LOGIN_PAGE,
      ]),
      isActive: "true",
      isPublished: "true",
    },
    headers: {},
  });
  assert.equal(validAdminService.success, true);

  const validOwnerReq = createOwnerServiceRequestSchema("en").safeParse({
    body: {
      items: JSON.stringify([
        { serviceId: "65f000000000000000000010", quantity: 3, notes: "2D USB" },
      ]),
      address: "15 Nasr City, Cairo",
      preferredContactTime: "After 2 PM",
    },
    headers: {},
  });
  assert.equal(validOwnerReq.success, true);

  const validPublicLead = createPublicServiceLeadSchema().safeParse({
    body: {
      items: [{ serviceId: "65f000000000000000000010", quantity: 1 }],
      contactName: "Dr. Sara Ali",
      phone: "+201001234567",
      email: "sara@pharmacy.eg",
      pharmacyName: "Al-Amal Pharmacy",
      location: "Giza - Dokki",
      website: "",
    },
    headers: {},
  });
  assert.equal(validPublicLead.success, true);

  // Rejects invalid email or missing contact fields
  const invalidPublicLead = createPublicServiceLeadSchema().safeParse({
    body: {
      items: [{ serviceId: "65f000000000000000000010", quantity: 1 }],
      contactName: "A",
      phone: "123",
      email: "not-an-email",
      pharmacyName: "",
      location: "",
    },
    headers: {},
  });
  assert.equal(invalidPublicLead.success, false);

  const validAdminUpdate = adminUpdateServiceRequestSchema("en").safeParse({
    params: { id: "65f000000000000000000011" },
    body: {
      status: ServiceRequestStatusEnum.QUOTATION_SENT,
      quotedPriceMinor: 300000,
      shareQuotation: true,
      ownerVisibleMessage: "Quotation attached for 3 scanners",
    },
    headers: {},
  });
  assert.equal(validAdminUpdate.success, true);

  const validNote = adminInternalNoteSchema("en").safeParse({
    params: { id: "65f000000000000000000011" },
    body: { note: "Follow up on Sunday morning with supplier quote" },
    headers: {},
  });
  assert.equal(validNote.success, true);
});

test("Platform Services — HTTP routes enforce strict auth for owner/admin and open validation for public leads", async () => {
  const [{ createApp }, { default: request }] = await Promise.all([
    import("../src/app.js"),
    import("supertest"),
  ]);
  const app = createApp();

  // Unauthenticated access to owner & admin routes MUST be rejected with 401
  const ownerCatalog = await request(app).get("/platform-services/owner/catalog");
  assert.equal(ownerCatalog.status, 401);

  const ownerReqs = await request(app).get("/platform-services/owner/requests");
  assert.equal(ownerReqs.status, 401);

  const adminServices = await request(app).get("/platform-services/admin/services");
  assert.equal(adminServices.status, 401);

  const adminReqs = await request(app).get("/platform-services/admin/requests");
  assert.equal(adminReqs.status, 401);

  // Public lead route is accessible without auth and enforces Zod validation (400 on invalid payload)
  const invalidLeadRes = await request(app)
    .post("/platform-services/public/leads")
    .send({ contactName: "A" });
  assert.equal(invalidLeadRes.status, 400);
});
