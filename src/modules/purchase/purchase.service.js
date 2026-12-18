import {
  ActivityActionEnum,
  BatchStatusEnum,
  NotificationTypeEnum,
  PurchaseStatusEnum,
  RoleEnum,
  StockMovementTypeEnum,
  SupplierLedgerTypeEnum,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import { appendSupplierLedgerEntry } from "../supplier/supplierLedger.service.js";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import {
  notifyOwner,
  resolveLowStockAlert,
} from "../../common/services/notification.service.js";
import {
  buildMeta,
  combineDateTime,
  escapeRegex,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  FileModel,
  MedicineModel,
  nextSequence,
  OcrJobModel,
  PharmacyStockModel,
  PurchaseInvoiceItemModel,
  PurchaseInvoiceModel,
  StockBatchModel,
  StockMovementModel,
  SupplierModel,
  TenantMedicineSettingModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";
import {
  computePurchaseLine,
  computeStockStatus,
  computeWeightedAverageCost,
  validateScannerItemPricing,
} from "../accounting/costing.calc.js";
import { computePurchaseItemDiscountRank } from "../accounting/medicineRank.calc.js";
import { refreshStockSummary } from "../accounting/fefo.service.js";
import {
  CATALOG_SYNC_SOURCES,
  syncBarcodesForInvoiceSafe,
} from "../catalog/barcodeSync.service.js";
import { scheduleForecastRecalculation } from "../inventory/forecasting.service.js";
import { getTenantSettings } from "../settings/settings.service.js";

const validateAndComputeItems = async (items, ownerId) => {
  const medIds = [...new Set(items.map((i) => String(i.medicineId)))];
  const meds = await MedicineModel.find({
    _id: { $in: medIds },
    $or: [
      { scope: "global", ownerId: null },
      { scope: "tenant", ownerId },
    ],
  })
    .select(
      "_id brandName brandNameAr genericName activeIngredient concentration dosageForm manufacturer packageSize unitOfMeasurement barcode defaultSellingPriceMinor isStripBased stripsPerPack packagingType",
    )
    .lean();
  if (meds.length !== medIds.length) {
    const foundSet = new Set(meds.map((m) => String(m._id)));
    const missingIds = medIds.filter((id) => !foundSet.has(id));
    throw BadRequestException({
      message: `One or more medicines were not found in the catalog (${missingIds.join(", ")})`,
    });
  }

  const medMap = new Map(meds.map((m) => [String(m._id), m]));

  let subtotalMinor = 0;
  let discountMinor = 0;
  let totalMinor = 0;

  const computed = items.map((item) => {
    const med = medMap.get(String(item.medicineId));
    const stripsPerPack = med?.isStripBased
      ? Math.max(2, med.stripsPerPack ?? 1)
      : 1;
    let normalizedItem = item;
    if (
      item.pricingSource === "barcode_scan" ||
      item.pharmacistDiscountMinor !== undefined ||
      item.pharmacistDiscountPctBps !== undefined
    ) {
      const resolvedPricing = validateScannerItemPricing({
        sellingPriceMinor: item.sellingPriceMinor,
        unitPurchasePriceMinor: item.unitPurchasePriceMinor,
        pharmacistDiscountMinor: item.pharmacistDiscountMinor,
        pharmacistDiscountType: item.pharmacistDiscountType,
        pharmacistDiscountPctBps: item.pharmacistDiscountPctBps,
      });
      normalizedItem = {
        ...item,
        sellingPriceMinor: resolvedPricing.sellingPriceMinor,
        unitPurchasePriceMinor: resolvedPricing.unitPurchasePriceMinor,
        pharmacistDiscountMinor: resolvedPricing.pharmacistDiscountMinor,
        pharmacistDiscountType: resolvedPricing.pharmacistDiscountType,
        pharmacistDiscountPctBps: resolvedPricing.discountPctBps,
        pricingSource: item.pricingSource ?? "barcode_scan",
      };
    }
    const calc = computePurchaseLine({ ...normalizedItem, stripsPerPack });
    const validatedSellingForRank =
      normalizedItem.sellingPriceMinor && normalizedItem.sellingPriceMinor > 0
        ? normalizedItem.sellingPriceMinor
        : med?.defaultSellingPriceMinor && med.defaultSellingPriceMinor > 0
          ? med.defaultSellingPriceMinor
          : null;
    const rankInfo = computePurchaseItemDiscountRank({
      sellingPriceMinor: validatedSellingForRank,
      lineNetTotalMinor: calc.lineNetTotalMinor,
      quantity: normalizedItem.quantity,
      bonusQuantity: normalizedItem.bonusQuantity ?? 0,
      unitPurchasePriceMinor: normalizedItem.unitPurchasePriceMinor,
    });
    subtotalMinor += calc.lineGrossTotalMinor;
    discountMinor += calc.lineDiscountMinor;
    totalMinor += calc.lineNetTotalMinor;
    return {
      ...normalizedItem,
      medSnapshot: med,
      expiryDateObj: combineDateTime(normalizedItem.expiryDate),
      ...calc,
      effectiveDiscountPctBps: rankInfo.discountPctBps,
      purchaseDiscountRank: rankInfo.rank,
    };
  });

  return { computed, subtotalMinor, discountMinor, totalMinor };
};

export const listPurchases = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["invoiceDate", "createdAt", "totalMinor", "status"],
    defaultSort: "invoiceDate:desc",
  });

  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;
  if (query.supplierId) filter.supplierId = query.supplierId;
  if (query.status) filter.status = query.status;
  if (query.from || query.to) {
    filter.invoiceDate = {};
    if (query.from) filter.invoiceDate.$gte = combineDateTime(query.from);
    if (query.to) filter.invoiceDate.$lte = combineDateTime(query.to, "23:59");
  }
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [{ invoiceNumber: rx }, { supplierInvoiceNumber: rx }];
  }

  const [rows, total] = await Promise.all([
    PurchaseInvoiceModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("supplierId", "name")
      .populate("createdBy", "fullName")
      .populate("approvedBy", "fullName")
      .lean(),
    PurchaseInvoiceModel.countDocuments(filter),
  ]);

  return { count: rows.length, data: rows, meta: buildMeta({ ...p, total }) };
};

export const getPurchase = async (id, user) => {
  const invoice = await PurchaseInvoiceModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  })
    .populate("branchId", "name address")
    .populate("supplierId", "name phone")
    .populate("createdBy", "fullName")
    .populate("approvedBy", "fullName")
    .populate("invoiceFileId", "originalName mimeType size")
    .lean();
  if (!invoice) throw NotFoundException({ message: "Purchase invoice not found" });
  await assertBranchAccess(user, invoice.branchId._id ?? invoice.branchId, {
    requireActive: false,
  });

  const items = await PurchaseInvoiceItemModel.find({
    purchaseInvoiceId: invoice._id,
  })
    .populate(
      "medicineId",
      "brandName brandNameAr genericName barcode concentration dosageForm manufacturer isStripBased stripsPerPack packagingType",
    )
    .lean();

  // Owner-only visibility for medicine discount rank & supplier margin metadata
  const serializedItems =
    user.role === RoleEnum.OWNER
      ? items
      : items.map(
          ({
            effectiveDiscountPctBps: _bps,
            purchaseDiscountRank: _rank,
            ...rest
          }) => rest,
        );

  return { ...invoice, items: serializedItems };
};

/** Creates a purchase invoice in DRAFT or PENDING_REVIEW. NEVER touches inventory (BR-08). */
export const createPurchase = async (input, user, ip) => {
  await assertBranchAccess(user, input.branchId, { requireActive: true });

  const supplier = await SupplierModel.findOne({
    _id: input.supplierId,
    ownerId: user.ownerId,
  }).lean();
  if (!supplier) throw NotFoundException({ message: "Supplier not found" });

  if (input.invoiceFileId) {
    const ownedFile = await FileModel.exists({
      _id: input.invoiceFileId,
      ownerId: user.ownerId,
    });
    if (!ownedFile) {
      throw NotFoundException({ message: "Invoice attachment file not found" });
    }
  }

  if (input.idempotencyKey) {
    const existing = await PurchaseInvoiceModel.findOne({
      createdBy: user._id,
      idempotencyKey: input.idempotencyKey,
    })
      .select("_id")
      .lean();
    if (existing) return getPurchase(existing._id, user);
  }

  const { computed, subtotalMinor, discountMinor, totalMinor } =
    await validateAndComputeItems(input.items, user.ownerId);

  const statedTotalMinor = input.statedTotalMinor;
  const totalDiscrepancyMinor =
    statedTotalMinor !== undefined ? totalMinor - statedTotalMinor : 0;

  const seq = await nextSequence(`purchase_${user.ownerId}`);
  const invoiceNumber = `PUR-${String(seq).padStart(6, "0")}`;
  const status =
    input.submitForReview || isBranchScopedRole(user.role)
      ? PurchaseStatusEnum.PENDING_REVIEW
      : PurchaseStatusEnum.DRAFT;

  const created = await runInTransaction(async (session) => {
    const [inv] = await PurchaseInvoiceModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: input.branchId,
          supplierId: supplier._id,
          invoiceNumber,
          supplierInvoiceNumber: input.supplierInvoiceNumber,
          invoiceDate: combineDateTime(input.invoiceDate),
          status,
          source: input.source,
          ocrJobId: input.ocrJobId,
          invoiceFileId: input.invoiceFileId,
          subtotalMinor,
          discountMinor,
          totalMinor,
          statedTotalMinor,
          totalDiscrepancyMinor,
          notes: input.notes,
          idempotencyKey: input.idempotencyKey,
          createdBy: user._id,
        },
      ],
      { session },
    );

    await PurchaseInvoiceItemModel.create(
      computed.map((item) => ({
        ownerId: user.ownerId,
        branchId: input.branchId,
        purchaseInvoiceId: inv._id,
        medicineId: item.medicineId,
        quantity: item.quantity,
        bonusQuantity: item.bonusQuantity,
        stripsPerPackSnapshot: item.stripsPerPackSnapshot ?? 1,
        receivedBaseUnits: item.receivedBaseUnits,
        unitPurchasePriceMinor: item.unitPurchasePriceMinor,
        discountType: item.discountType,
        discountValue: item.discountValue,
        lineGrossTotalMinor: item.lineGrossTotalMinor,
        lineDiscountMinor: item.lineDiscountMinor,
        lineNetTotalMinor: item.lineNetTotalMinor,
        effectiveUnitCostMinor: item.effectiveUnitCostMinor,
        sellingPriceMinor: item.sellingPriceMinor,
        ...(item.pharmacistDiscountMinor !== undefined
          ? { pharmacistDiscountMinor: item.pharmacistDiscountMinor }
          : {}),
        ...(item.pharmacistDiscountType
          ? { pharmacistDiscountType: item.pharmacistDiscountType }
          : {}),
        ...(item.pharmacistDiscountPctBps !== undefined
          ? { pharmacistDiscountPctBps: item.pharmacistDiscountPctBps }
          : {}),
        ...(item.pricingSource ? { pricingSource: item.pricingSource } : {}),
        effectiveDiscountPctBps: item.effectiveDiscountPctBps ?? null,
        purchaseDiscountRank: item.purchaseDiscountRank ?? null,
        batchNumber: item.batchNumber,
        expiryDate: item.expiryDateObj,
        ...(item.scannedBarcode ? { scannedBarcode: item.scannedBarcode } : {}),
      })),
      { session, ordered: true },
    );

    if (input.ocrJobId) {
      await OcrJobModel.updateOne(
        { _id: input.ocrJobId, ownerId: user.ownerId },
        { $set: { purchaseInvoiceId: inv._id } },
        { session },
      );
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: input.branchId,
      action: ActivityActionEnum.PURCHASE_CREATED,
      entityType: "purchase_invoice",
      entityId: inv._id,
      newValues: {
        invoiceNumber,
        status,
        totalMinor,
        itemsCount: computed.length,
      },
      ip,
      session,
    });

    return inv;
  });

  if (status === PurchaseStatusEnum.PENDING_REVIEW && isBranchScopedRole(user.role)) {
    await notifyOwner({
      ownerId: user.ownerId,
      branchId: input.branchId,
      type: NotificationTypeEnum.PURCHASE_PENDING_REVIEW,
      title: "Purchase Invoice Pending Approval",
      titleAr: "فاتورة شراء بانتظار الاعتماد",
      message: `${user.fullName} submitted purchase invoice ${invoiceNumber} for approval.`,
      messageAr: `قام ${user.fullName} بإرسال فاتورة الشراء ${invoiceNumber} للاعتماد.`,
      entityType: "purchase_invoice",
      entityId: created._id,
    });
  }

  // Non-blocking post-commit barcode sync with central Reference Medicine Catalog
  const purchaseBarcodeEntries = [];
  for (const item of computed) {
    if (item.scannedBarcode) {
      purchaseBarcodeEntries.push({
        barcode: item.scannedBarcode,
        medicine: item.medSnapshot,
      });
    }
    if (item.medSnapshot?.barcode) {
      purchaseBarcodeEntries.push({
        barcode: item.medSnapshot.barcode,
        medicine: item.medSnapshot,
      });
    }
  }
  if (purchaseBarcodeEntries.length > 0) {
    await syncBarcodesForInvoiceSafe({
      source: CATALOG_SYNC_SOURCES.INVOICE_PURCHASE,
      entries: purchaseBarcodeEntries,
    });
  }

  return getPurchase(created._id, user);
};

export const updatePurchase = async (id, patch, user, ip) => {
  const inv = await PurchaseInvoiceModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!inv) throw NotFoundException({ message: "Purchase invoice not found" });
  await assertBranchAccess(user, inv.branchId, { requireActive: true });

  if (
    inv.status !== PurchaseStatusEnum.DRAFT &&
    inv.status !== PurchaseStatusEnum.PENDING_REVIEW
  ) {
    throw ConflictException({
      message: "Only draft or pending_review purchase invoices can be edited",
    });
  }

  let updatedComputed = [];
  await runInTransaction(async (session) => {
    if (patch.supplierId) {
      const sup = await SupplierModel.findOne({
        _id: patch.supplierId,
        ownerId: user.ownerId,
      })
        .session(session)
        .lean();
      if (!sup) throw NotFoundException({ message: "Supplier not found" });
      inv.supplierId = sup._id;
    }
    if (patch.supplierInvoiceNumber !== undefined)
      inv.supplierInvoiceNumber = patch.supplierInvoiceNumber;
    if (patch.invoiceDate) inv.invoiceDate = combineDateTime(patch.invoiceDate);
    if (patch.notes !== undefined) inv.notes = patch.notes;
    if (patch.statedTotalMinor !== undefined)
      inv.statedTotalMinor = patch.statedTotalMinor;

    if (patch.items) {
      const { computed, subtotalMinor, discountMinor, totalMinor } =
        await validateAndComputeItems(patch.items, user.ownerId);
      updatedComputed = computed;
      inv.subtotalMinor = subtotalMinor;
      inv.discountMinor = discountMinor;
      inv.totalMinor = totalMinor;
      inv.totalDiscrepancyMinor =
        inv.statedTotalMinor !== undefined
          ? totalMinor - inv.statedTotalMinor
          : 0;

      await PurchaseInvoiceItemModel.deleteMany(
        { purchaseInvoiceId: inv._id },
        { session },
      );
      await PurchaseInvoiceItemModel.create(
        computed.map((item) => ({
          ownerId: user.ownerId,
          branchId: inv.branchId,
          purchaseInvoiceId: inv._id,
          medicineId: item.medicineId,
          quantity: item.quantity,
          bonusQuantity: item.bonusQuantity,
          stripsPerPackSnapshot: item.stripsPerPackSnapshot ?? 1,
          receivedBaseUnits: item.receivedBaseUnits,
          unitPurchasePriceMinor: item.unitPurchasePriceMinor,
          discountType: item.discountType,
          discountValue: item.discountValue,
          lineGrossTotalMinor: item.lineGrossTotalMinor,
          lineDiscountMinor: item.lineDiscountMinor,
          lineNetTotalMinor: item.lineNetTotalMinor,
          effectiveUnitCostMinor: item.effectiveUnitCostMinor,
          sellingPriceMinor: item.sellingPriceMinor,
          ...(item.pharmacistDiscountMinor !== undefined
            ? { pharmacistDiscountMinor: item.pharmacistDiscountMinor }
            : {}),
          ...(item.pharmacistDiscountType
            ? { pharmacistDiscountType: item.pharmacistDiscountType }
            : {}),
          ...(item.pharmacistDiscountPctBps !== undefined
            ? { pharmacistDiscountPctBps: item.pharmacistDiscountPctBps }
            : {}),
          ...(item.pricingSource ? { pricingSource: item.pricingSource } : {}),
          batchNumber: item.batchNumber,
          expiryDate: item.expiryDateObj,
          ...(item.scannedBarcode ? { scannedBarcode: item.scannedBarcode } : {}),
        })),
        { session, ordered: true },
      );
    }

    await inv.save({ session });
    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: inv.branchId,
      action: ActivityActionEnum.PURCHASE_UPDATED,
      entityType: "purchase_invoice",
      entityId: inv._id,
      newValues: { totalMinor: inv.totalMinor },
      ip,
      session,
    });
  });

  if (updatedComputed.length > 0) {
    const updatedBarcodeEntries = [];
    for (const item of updatedComputed) {
      if (item.scannedBarcode) {
        updatedBarcodeEntries.push({
          barcode: item.scannedBarcode,
          medicine: item.medSnapshot,
        });
      }
      if (item.medSnapshot?.barcode) {
        updatedBarcodeEntries.push({
          barcode: item.medSnapshot.barcode,
          medicine: item.medSnapshot,
        });
      }
    }
    if (updatedBarcodeEntries.length > 0) {
      await syncBarcodesForInvoiceSafe({
        source: CATALOG_SYNC_SOURCES.INVOICE_PURCHASE,
        entries: updatedBarcodeEntries,
      });
    }
  }

  return getPurchase(id, user);
};

/**
 * Atomic Purchase Approval (Section 6.4):
 * Claims status -> creates stock_batches -> updates branch pharmacy_stock & WAC ->
 * inserts stock_movements -> writes immutable audit log.
 */
export const approvePurchase = async (id, user, ip) => {
  const existing = await PurchaseInvoiceModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  }).lean();
  if (!existing)
    throw NotFoundException({ message: "Purchase invoice not found" });
  await assertBranchAccess(user, existing.branchId, { requireActive: true });

  const settings = await getTenantSettings(user.ownerId);
  const replenishedKeys = [];

  await runInTransaction(async (session) => {
    const claimed = await PurchaseInvoiceModel.findOneAndUpdate(
      {
        _id: id,
        ownerId: user.ownerId,
        status: {
          $in: [PurchaseStatusEnum.DRAFT, PurchaseStatusEnum.PENDING_REVIEW],
        },
      },
      {
        $set: {
          status: PurchaseStatusEnum.APPROVED,
          approvedBy: user._id,
          approvedAt: new Date(),
        },
      },
      { new: true, session },
    ).lean();
    if (!claimed) {
      throw ConflictException({
        message: "Purchase invoice is already approved or cancelled",
      });
    }

    const items = await PurchaseInvoiceItemModel.find({
      purchaseInvoiceId: claimed._id,
    }).session(session);
    if (!items.length) {
      throw BadRequestException({ message: "Purchase invoice has no items" });
    }

    for (const item of items) {
      const stripsFactor = Math.max(1, item.stripsPerPackSnapshot ?? 1);
      const originalBaseUnits = item.quantity * stripsFactor;
      const bonusBaseUnits = (item.bonusQuantity ?? 0) * stripsFactor;
      const totalIncomingQty =
        item.receivedBaseUnits ?? originalBaseUnits + bonusBaseUnits;

      let stock = await PharmacyStockModel.findOne({
        ownerId: user.ownerId,
        branchId: claimed.branchId,
        medicineId: item.medicineId,
      }).session(session);

      const med = await MedicineModel.findById(item.medicineId)
        .select("defaultSellingPriceMinor")
        .session(session)
        .lean();
      const tenantMed = await TenantMedicineSettingModel.findOne({
        ownerId: user.ownerId,
        medicineId: item.medicineId,
      })
        .session(session)
        .lean();

      const sellingPrice =
        item.sellingPriceMinor ??
        stock?.sellingPriceMinor ??
        tenantMed?.sellingPriceMinor ??
        med?.defaultSellingPriceMinor ??
        0;

      const rankInfo = computePurchaseItemDiscountRank({
        sellingPriceMinor: sellingPrice > 0 ? sellingPrice : null,
        lineNetTotalMinor: item.lineNetTotalMinor,
        quantity: item.quantity,
        bonusQuantity: item.bonusQuantity ?? 0,
        unitPurchasePriceMinor: item.unitPurchasePriceMinor,
      });

      const [batch] = await StockBatchModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: claimed.branchId,
            medicineId: item.medicineId,
            supplierId: claimed.supplierId,
            purchaseInvoiceId: claimed._id,
            batchNumber: item.batchNumber,
            unitPurchasePriceMinor: item.unitPurchasePriceMinor,
            effectiveUnitCostMinor: item.effectiveUnitCostMinor,
            sellingPriceSnapshotMinor: sellingPrice > 0 ? sellingPrice : null,
            purchaseDiscountPctBps: rankInfo.discountPctBps,
            purchaseDiscountRank: rankInfo.rank,
            originalQuantity: originalBaseUnits,
            bonusQuantity: bonusBaseUnits,
            remainingQuantity: totalIncomingQty,
            expiryDate: item.expiryDate,
            status: BatchStatusEnum.ACTIVE,
            createdBy: user._id,
          },
        ],
        { session },
      );

      item.createdBatchId = batch._id;
      item.effectiveDiscountPctBps = rankInfo.discountPctBps;
      item.purchaseDiscountRank = rankInfo.rank;
      await item.save({ session });

      const balanceBefore = stock?.availableQuantity ?? 0;
      const newWac = computeWeightedAverageCost({
        existingQty: balanceBefore,
        existingAvgCostMinor: stock?.weightedAvgCostMinor ?? 0,
        incomingQty: totalIncomingQty,
        incomingTotalCostMinor: item.lineNetTotalMinor,
      });
      const threshold =
        stock?.minStockThreshold ??
        tenantMed?.minStockThreshold ??
        settings.defaultMinStockThreshold ??
        10;

      if (!stock) {
        [stock] = await PharmacyStockModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: claimed.branchId,
              medicineId: item.medicineId,
              availableQuantity: totalIncomingQty,
              weightedAvgCostMinor: newWac,
              sellingPriceMinor: sellingPrice,
              nearestExpiryDate: item.expiryDate,
              minStockThreshold: threshold,
              stockStatus: computeStockStatus(totalIncomingQty, threshold),
            },
          ],
          { session },
        );
      } else {
        stock.availableQuantity = balanceBefore + totalIncomingQty;
        stock.weightedAvgCostMinor = newWac;
        if (item.sellingPriceMinor !== undefined) {
          stock.sellingPriceMinor = item.sellingPriceMinor;
        }
        await stock.save({ session });
      }

      const refreshed = await refreshStockSummary({
        session,
        ownerId: user.ownerId,
        branchId: claimed.branchId,
        medicineId: item.medicineId,
        timezone: settings.timezone,
      });
      if (
        refreshed &&
        refreshed.availableQuantity > refreshed.minStockThreshold
      ) {
        replenishedKeys.push({
          branchId: claimed.branchId,
          medicineId: item.medicineId,
        });
      }

      await StockMovementModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: claimed.branchId,
            medicineId: item.medicineId,
            batchId: batch._id,
            type: StockMovementTypeEnum.PURCHASE_IN,
            quantityDelta: totalIncomingQty,
            unitCostMinor: item.effectiveUnitCostMinor,
            totalCostMinor: item.lineNetTotalMinor,
            balanceBefore,
            balanceAfter: balanceBefore + totalIncomingQty,
            referenceType: "purchase_invoice",
            referenceId: claimed._id,
            reason: `Purchase approved ${claimed.invoiceNumber}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    if (claimed.supplierId && claimed.totalMinor > 0) {
      await appendSupplierLedgerEntry({
        session,
        ownerId: user.ownerId,
        branchId: claimed.branchId,
        supplierId: claimed.supplierId,
        type: SupplierLedgerTypeEnum.PURCHASE_APPROVED,
        deltaMinor: claimed.totalMinor,
        sourceType: "purchase_invoice",
        sourceId: claimed._id,
        referenceNumber: claimed.invoiceNumber,
        description: `Purchase invoice ${claimed.invoiceNumber}`,
        occurredAt: claimed.approvedAt || new Date(),
        performedBy: user._id,
      });
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: claimed.branchId,
      action: ActivityActionEnum.PURCHASE_APPROVED,
      entityType: "purchase_invoice",
      entityId: claimed._id,
      newValues: {
        invoiceNumber: claimed.invoiceNumber,
        totalMinor: claimed.totalMinor,
        itemsCount: items.length,
      },
      ip,
      session,
    });
  });

  // Recalculate predictive stock forecasts for all replenished medicines (non-blocking)
  const affectedPairs = [];
  for (const rk of replenishedKeys) {
    affectedPairs.push({ branchId: rk.branchId, medicineId: rk.medicineId });
  }
  const purchaseItemsForForecast = await PurchaseInvoiceItemModel.find({
    purchaseInvoiceId: id,
  })
    .select("medicineId")
    .lean();
  for (const pi of purchaseItemsForForecast) {
    affectedPairs.push({ branchId: existing.branchId, medicineId: pi.medicineId });
  }
  await scheduleForecastRecalculation({
    ownerId: user.ownerId,
    pairs: affectedPairs,
  });

  return getPurchase(id, user);
};

export const rejectPurchase = async (id, { reason }, user, ip) => {
  const inv = await PurchaseInvoiceModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!inv) throw NotFoundException({ message: "Purchase invoice not found" });
  await assertBranchAccess(user, inv.branchId, { requireActive: false });

  if (
    inv.status !== PurchaseStatusEnum.DRAFT &&
    inv.status !== PurchaseStatusEnum.PENDING_REVIEW
  ) {
    throw ConflictException({
      message: "Only draft or pending_review purchase invoices can be rejected",
    });
  }

  const oldStatus = inv.status;
  inv.status = PurchaseStatusEnum.REJECTED;
  inv.rejectedBy = user._id;
  inv.rejectedAt = new Date();
  inv.rejectReason = reason;
  await inv.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: inv.branchId,
    action: ActivityActionEnum.PURCHASE_REJECTED,
    entityType: "purchase_invoice",
    entityId: inv._id,
    oldValues: { status: oldStatus },
    newValues: { status: PurchaseStatusEnum.REJECTED },
    reason,
    ip,
  });

  return getPurchase(id, user);
};

export const cancelPurchase = async (id, { reason }, user, ip) => {
  const inv = await PurchaseInvoiceModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  }).lean();
  if (!inv) throw NotFoundException({ message: "Purchase invoice not found" });
  if (inv.status === PurchaseStatusEnum.CANCELLED) {
    throw ConflictException({ message: "Purchase invoice is already cancelled" });
  }

  const settings = await getTenantSettings(user.ownerId);

  await runInTransaction(async (session) => {
    // Return pre-update document (`new: false`) so status branching reflects the exact state claimed inside the tx
    const prior = await PurchaseInvoiceModel.findOneAndUpdate(
      { _id: id, ownerId: user.ownerId, status: { $ne: PurchaseStatusEnum.CANCELLED } },
      {
        $set: {
          status: PurchaseStatusEnum.CANCELLED,
          cancelledBy: user._id,
          cancelledAt: new Date(),
          cancelReason: reason,
        },
      },
      { new: false, session },
    ).lean();
    if (!prior) {
      throw ConflictException({ message: "Purchase invoice is already cancelled" });
    }

    if (prior.status === PurchaseStatusEnum.APPROVED) {
      const items = await PurchaseInvoiceItemModel.find({
        purchaseInvoiceId: prior._id,
      }).session(session);
      for (const item of items) {
        const stripsFactor = Math.max(1, item.stripsPerPackSnapshot ?? 1);
        const totalQty =
          item.receivedBaseUnits ??
          (item.quantity + (item.bonusQuantity ?? 0)) * stripsFactor;
        const batch = await StockBatchModel.findOne({
          _id: item.createdBatchId,
          ownerId: user.ownerId,
        }).session(session);
        if (!batch || batch.remainingQuantity < totalQty) {
          throw ConflictException({
            message: `Cannot cancel approved invoice: batch ${item.batchNumber} has already been partially sold or adjusted`,
          });
        }
        batch.remainingQuantity = 0;
        batch.status = BatchStatusEnum.DEPLETED;
        await batch.save({ session });

        const stock = await PharmacyStockModel.findOne({
          ownerId: user.ownerId,
          branchId: inv.branchId,
          medicineId: item.medicineId,
        }).session(session);
        const before = stock?.availableQuantity ?? 0;

        await refreshStockSummary({
          session,
          ownerId: user.ownerId,
          branchId: inv.branchId,
          medicineId: item.medicineId,
          timezone: settings.timezone,
        });

        await StockMovementModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: inv.branchId,
              medicineId: item.medicineId,
              batchId: batch._id,
              type: StockMovementTypeEnum.PURCHASE_CANCEL_OUT,
              quantityDelta: -totalQty,
              unitCostMinor: item.effectiveUnitCostMinor,
              totalCostMinor: -item.lineNetTotalMinor,
              balanceBefore: before,
              balanceAfter: Math.max(0, before - totalQty),
              referenceType: "purchase_invoice",
              referenceId: prior._id,
              reason: `Purchase cancelled: ${reason}`,
              performedBy: user._id,
            },
          ],
          { session },
        );
      }

      if (prior.supplierId && prior.totalMinor > 0) {
        await appendSupplierLedgerEntry({
          session,
          ownerId: user.ownerId,
          branchId: prior.branchId,
          supplierId: prior.supplierId,
          type: SupplierLedgerTypeEnum.PURCHASE_CANCELLED,
          deltaMinor: -prior.totalMinor,
          sourceType: "purchase_invoice",
          sourceId: prior._id,
          referenceNumber: `${prior.invoiceNumber}-CANCEL`,
          description: `Cancelled purchase ${prior.invoiceNumber}: ${reason}`,
          occurredAt: new Date(),
          performedBy: user._id,
        });
      }
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: inv.branchId,
      action: ActivityActionEnum.PURCHASE_CANCELLED,
      entityType: "purchase_invoice",
      entityId: inv._id,
      oldValues: { status: inv.status },
      newValues: { status: PurchaseStatusEnum.CANCELLED },
      reason,
      ip,
      session,
    });
  });

  if (inv.status === PurchaseStatusEnum.APPROVED) {
    const cancelledItems = await PurchaseInvoiceItemModel.find({
      purchaseInvoiceId: inv._id,
    })
      .select("medicineId")
      .lean();
    await scheduleForecastRecalculation({
      ownerId: user.ownerId,
      pairs: cancelledItems.map((it) => ({
        branchId: inv.branchId,
        medicineId: it.medicineId,
      })),
    });
  }

  return getPurchase(id, user);
};
