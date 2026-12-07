import {
  ActivityActionEnum,
  BatchStatusEnum,
  CashDirectionEnum,
  CashTransactionTypeEnum,
  CustomerLedgerTypeEnum,
  CustomerTypeEnum,
  DeliveryCollectionStatusEnum,
  DeliveryStatusEnum,
  NotificationTypeEnum,
  PaymentMethodEnum,
  ReturnConditionEnum,
  RoleEnum,
  SaleInvoiceTypeEnum,
  SalePaymentStatusEnum,
  SalePaymentSummaryEnum,
  SaleStatusEnum,
  ShiftStatusEnum,
  StockMovementTypeEnum,
  UserStatusEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { compare } from "../../common/security/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import {
  notifyOwner,
  resolveLowStockAlert,
  upsertLowStockAlert,
} from "../../common/services/notification.service.js";
import {
  buildMeta,
  buildMultiFieldTextClause,
  buildMultilingualRegex,
  combineDateTime,
  escapeRegex,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  CashTransactionModel,
  CustomerLedgerModel,
  CustomerModel,
  DeliveryCollectionModel,
  DeliveryPersonModel,
  MedicineBarcodeModel,
  MedicineModel,
  nextSequence,
  PharmacyStockModel,
  PrescriptionScanModel,
  ReturnInspectionModel,
  SalePaymentModel,
  SalesInvoiceItemModel,
  SalesInvoiceModel,
  SalesReturnItemModel,
  SalesReturnModel,
  ShiftModel,
  StockBatchModel,
  StockMovementModel,
  TenantMedicineSettingModel,
  UserModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";
import {
  computeReturnLineRefund,
  computeWeightedAverageCost,
} from "../accounting/costing.calc.js";
import {
  allocateFefoBatches,
  evaluateNearExpiry,
  previewFefoBatches,
  refreshStockSummary,
} from "../accounting/fefo.service.js";
import { scheduleForecastRecalculation } from "../inventory/forecasting.service.js";
import {
  dispatchDeliveryWhatsappNotification,
  dispatchSalesInvoiceWhatsappNotification,
} from "../whatsapp/whatsapp.service.js";
import { identifyMedicineByBarcode } from "../medicine/medicine.service.js";
import { parseScannedBarcode } from "../medicine/barcode.parser.js";
import { buildBarcodeMatchClause } from "../medicine/barcodeSearch.service.js";
import {
  decomposeStockUnits,
  resolveEffectiveStripPriceMinor,
  resolveSaleItemUnitsAndPricing,
} from "../medicine/packaging.util.js";
import { allocateCustomerCodeForTenant } from "../customer/customer.service.js";
import { normalizePhoneNumber } from "../customer/phone.util.js";
import { percentOf } from "../accounting/money.js";
import {
  computeInvoiceDiscount,
  evaluateDiscountAuthorization,
} from "./discount.calc.js";
import { computeSaleSettlement } from "./payment.calc.js";
import { getTenantSettings } from "../settings/settings.service.js";
import { serializeReturn, serializeSale } from "./sale.serializer.js";

/**
 * Resolves a scanned barcode (1D or 2D GS1 DataMatrix) for POS dispensing.
 * - Enforces tenant & branch isolation (`assertBranchAccess`)
 * - Computes package unit & conversion factor
 * - Previews eligible non-expired FEFO batch allocations (NEVER mutates stock)
 * - Flags expired GS1 scans, archived medicines, or insufficient stock
 */
export const scanBarcodeForPos = async (
  { barcode, branchId, requestedPackages = 1 },
  user,
) => {
  await assertBranchAccess(user, branchId, { requireActive: true });

  const identified = await identifyMedicineByBarcode(barcode, user, {
    branchId,
    includeExternal: false,
  });

  if (!identified.exists || !identified.medicine) {
    return {
      exists: false,
      posReady: false,
      reason: "not_found",
      parsed: identified.parsed,
      medicine: null,
      barcodeRecord: null,
      packageUnit: null,
      conversionFactor: 1,
      requestedPackages,
      requestedBaseUnits: requestedPackages,
      unitSellingPriceMinor: 0,
      packageSellingPriceMinor: 0,
      availableQuantity: 0,
      expiredStockQuantity: 0,
      eligibleBatches: [],
      fefoPreview: [],
      warnings: identified.parsed.warnings ?? [],
    };
  }

  const med = identified.medicine;
  const isStripBased = Boolean(med.isStripBased);
  const stripsPerPack = isStripBased ? Math.max(2, med.stripsPerPack || 1) : 1;
  const defaultSaleUnit = identified.defaultSaleUnit || "pack";
  const conversionFactor = identified.conversionFactor || 1;
  const packageUnit =
    identified.packageUnit || med.unitOfMeasurement || "box";
  const requestedBaseUnits = requestedPackages * conversionFactor;
  const warnings = [...(identified.parsed.warnings ?? [])];

  if (med.status !== "active") {
    const packPrice =
      identified.branchStock?.sellingPriceMinor ?? med.defaultSellingPriceMinor ?? 0;
    const stripPrice =
      identified.branchStock?.stripSellingPriceMinor ??
      resolveEffectiveStripPriceMinor({
        packSellingPriceMinor: packPrice,
        stripsPerPack,
        medStripPriceMinor: med.defaultStripSellingPriceMinor ?? null,
      });
    const avail = identified.branchStock?.availableQuantity ?? 0;
    const breakdown = decomposeStockUnits(avail, stripsPerPack, isStripBased);
    return {
      exists: true,
      posReady: false,
      reason: "medicine_archived",
      parsed: identified.parsed,
      medicine: med,
      barcodeRecord: identified.barcodeRecord,
      isStripBased,
      stripsPerPack,
      defaultSaleUnit,
      packageUnit,
      conversionFactor,
      requestedPackages,
      requestedBaseUnits,
      unitSellingPriceMinor: isStripBased ? stripPrice : packPrice,
      packSellingPriceMinor: packPrice,
      stripSellingPriceMinor: stripPrice,
      packageSellingPriceMinor: packPrice,
      availableQuantity: avail,
      availableCompletePacks: breakdown.completePacks,
      availableLooseStrips: breakdown.looseStrips,
      expiredStockQuantity: identified.branchStock?.expiredStockQuantity ?? 0,
      eligibleBatches: [],
      fefoPreview: [],
      warnings,
    };
  }

  const settings = await getTenantSettings(user.ownerId);
  const fefo = await previewFefoBatches({
    ownerId: user.ownerId,
    branchId: toObjectId(branchId),
    medicineId: toObjectId(med._id),
    requestedQty: isStripBased ? Math.min(requestedBaseUnits, 1) : requestedBaseUnits,
    timezone: settings.timezone,
  });

  const packSellingPriceMinor =
    identified.branchStock?.sellingPriceMinor ??
    med.defaultSellingPriceMinor ??
    0;
  const stripSellingPriceMinor =
    identified.branchStock?.stripSellingPriceMinor ??
    resolveEffectiveStripPriceMinor({
      packSellingPriceMinor,
      stripsPerPack,
      medStripPriceMinor: med.defaultStripSellingPriceMinor ?? null,
    });
  const unitSellingPriceMinor = isStripBased
    ? stripSellingPriceMinor
    : packSellingPriceMinor;
  const packageSellingPriceMinor = isStripBased
    ? packSellingPriceMinor
    : packSellingPriceMinor * conversionFactor;
  const breakdown = decomposeStockUnits(
    fefo.availableQuantity,
    stripsPerPack,
    isStripBased,
  );

  if (identified.parsed.isExpired) {
    warnings.push("Scanned package expiry date is expired — verify physical pack before dispensing");
  }

  const nearExpiryThreshold =
    settings.posNearExpiryAlertDays ??
    (Array.isArray(settings.expiryAlertDays) && settings.expiryAlertDays.length
      ? Math.max(...settings.expiryAlertDays)
      : 90);
  const nearExpiry = evaluateNearExpiry(
    fefo.eligibleBatches,
    nearExpiryThreshold,
    settings.timezone,
  );
  if (nearExpiry.isNearExpiry && nearExpiry.nearestEligibleBatch) {
    const expStr = new Date(nearExpiry.nearestEligibleBatch.expiryDate)
      .toISOString()
      .slice(0, 10);
    warnings.push(
      `Near-expiry batch (${nearExpiry.nearestEligibleBatch.batchNumber}) expires on ${expStr}. Available quantity: ${nearExpiry.nearestEligibleBatch.remainingQuantity}.`,
    );
  }

  let reason = "ok";
  let posReady = true;
  if (fefo.availableQuantity <= 0) {
    posReady = false;
    reason =
      fefo.expiredStockQuantity > 0 ? "expired_only" : "out_of_stock";
  } else if (!isStripBased && !fefo.canFulfill) {
    posReady = false;
    reason = "insufficient_stock";
  }

  return {
    exists: true,
    posReady,
    reason,
    parsed: identified.parsed,
    medicine: med,
    barcodeRecord: identified.barcodeRecord,
    isStripBased,
    stripsPerPack,
    defaultSaleUnit:
      isStripBased && fefo.availableQuantity < stripsPerPack
        ? "strip"
        : defaultSaleUnit,
    packageUnit,
    conversionFactor,
    requestedPackages,
    requestedBaseUnits,
    unitSellingPriceMinor,
    packSellingPriceMinor,
    stripSellingPriceMinor,
    packageSellingPriceMinor,
    availableQuantity: fefo.availableQuantity,
    availableCompletePacks: breakdown.completePacks,
    availableLooseStrips: breakdown.looseStrips,
    expiredStockQuantity: fefo.expiredStockQuantity,
    eligibleBatches: nearExpiry.eligibleBatches,
    nearestEligibleBatch: nearExpiry.nearestEligibleBatch,
    daysUntilExpiry: nearExpiry.daysUntilExpiry,
    isNearExpiry: nearExpiry.isNearExpiry,
    nearExpiryThresholdDays: nearExpiry.nearExpiryThresholdDays,
    fefoPreview: fefo.previewAllocations,
    warnings,
  };
};

/**
 * Pure delivery invoice initial settlement enforcer:
 * - Strictly rejects any upfront payment, cashReceivedMinor, customer credit, or immediate settlement fields.
 * - Computes expected delivery total = (productSubtotal - totalDiscount) + deliveryFeeMinor
 *   without touching medicine quantities or COGS.
 * - Guarantees newly created Delivery invoices always start as PENDING_DELIVERY / PENDING_COLLECTION
 *   with paidMinor = 0, unpaidMinor = totalMinor, and zero cash/payment records.
 */
export const resolveDeliveryInitialSettlement = ({
  subtotalMinor,
  totalDiscountMinor = 0,
  deliveryFeeMinor = 0,
  payments = [],
  cashReceivedMinor = 0,
  applyCustomerCredit = false,
  transferOverpaymentToCredit = false,
  allowPartialPayment = false,
  customerBalanceMinor = 0,
}) => {
  if (Array.isArray(payments) && payments.length > 0) {
    throw BadRequestException({
      message:
        "Delivery invoices cannot include upfront payments at creation; record payment via courier reconciliation",
    });
  }
  if ((cashReceivedMinor ?? 0) > 0) {
    throw BadRequestException({
      message:
        "Delivery invoices cannot record upfront cash received at creation",
    });
  }
  if (applyCustomerCredit) {
    throw BadRequestException({
      message:
        "Delivery invoices cannot apply customer account credit at creation",
    });
  }
  if (transferOverpaymentToCredit) {
    throw BadRequestException({
      message:
        "Delivery invoices cannot transfer overpayment to credit at creation",
    });
  }
  if (allowPartialPayment) {
    throw BadRequestException({
      message:
        "Delivery invoices remain pending courier collection; immediate partial settlement is not allowed at creation",
    });
  }

  const productNetMinor = Math.max(
    0,
    Math.trunc(subtotalMinor || 0) - Math.trunc(totalDiscountMinor || 0),
  );
  const feeMinor = Math.max(0, Math.trunc(deliveryFeeMinor || 0));
  const totalMinor = productNetMinor + feeMinor;

  return {
    productNetMinor,
    deliveryFeeMinor: feeMinor,
    totalMinor,
    paymentSummaryMethod: SalePaymentSummaryEnum.UNPAID,
    paymentStatus: SalePaymentStatusEnum.UNPAID,
    recordedPayments: [],
    paidMinor: 0,
    creditAppliedMinor: 0,
    unpaidMinor: totalMinor,
    overpaymentCreditMinor: 0,
    cashTenderedMinor: 0,
    changeReturnedMinor: 0,
    netCashInDrawerMinor: 0,
    ledgerDeltaMinor: 0,
    newCustomerBalanceMinor: Math.trunc(customerBalanceMinor || 0),
    status: SaleStatusEnum.PENDING_DELIVERY,
    collectionStatus: DeliveryCollectionStatusEnum.PENDING_COLLECTION,
  };
};

/**
 * Atomic POS Sale supporting Cash, Wallet, Bank Transfer, Visa, Mixed/Split Payments,
 * Customer Credit, Partial Payment (Debt), and Overpayment-to-Credit.
 */
export const createSale = async (input, user, ip) => {
  await assertBranchAccess(user, input.branchId, { requireActive: true });

  if (input.idempotencyKey) {
    const existing = await SalesInvoiceModel.findOne({
      cashierId: user._id,
      idempotencyKey: input.idempotencyKey,
    })
      .select("_id")
      .lean();
    if (existing) {
      return { sale: await getSale(existing._id, user), duplicate: true };
    }
  }

  const settings = await getTenantSettings(user.ownerId);
  const seq = await nextSequence(`sale_${user.ownerId}`);
  const invoiceNumber = `INV-${String(seq).padStart(6, "0")}`;
  const lowStockEvents = [];

  const createdId = await runInTransaction(async (session) => {
    // Require an active open shift on this branch
    const shift = await ShiftModel.findOne({
      ownerId: user.ownerId,
      branchId: input.branchId,
      status: ShiftStatusEnum.OPEN,
    }).session(session);
    if (!shift) {
      throw BadRequestException({
        message: "No active open shift on this branch. Open a shift before processing sales.",
      });
    }

    // Resolve optional customer (by ID or inline phone find-or-create) and snapshot historical details
    let customerDoc = null;
    let resolvedCustomerId = null;
    let customerSnapshot = null;
    if (input.customerId) {
      customerDoc = await CustomerModel.findOne({
        _id: input.customerId,
        ownerId: user.ownerId,
      }).session(session);
      if (!customerDoc) {
        throw NotFoundException({ message: "Customer not found" });
      }
      resolvedCustomerId = customerDoc._id;
      customerSnapshot = {
        phone: customerDoc.phone,
        normalizedPhone: customerDoc.normalizedPhone,
        name: customerDoc.name,
        customerType: customerDoc.customerType || CustomerTypeEnum.INDIVIDUAL,
        address: customerDoc.address,
      };
    } else if (input.customer?.phone) {
      const norm = normalizePhoneNumber(input.customer.phone);
      customerDoc = await CustomerModel.findOne({
        ownerId: user.ownerId,
        normalizedPhone: norm,
      }).session(session);
      if (!customerDoc) {
        const { code, tier } = await allocateCustomerCodeForTenant(
          user.ownerId,
          session,
        );
        [customerDoc] = await CustomerModel.create(
          [
            {
              ownerId: user.ownerId,
              customerCode: code,
              codeTier: tier,
              balanceMinor: 0,
              phone: input.customer.phone.trim(),
              normalizedPhone: norm,
              name: input.customer.name,
              customerType:
                input.customer.customerType || CustomerTypeEnum.INDIVIDUAL,
              address: input.customer.address,
              createdBy: user._id,
            },
          ],
          { session },
        );
      }
      resolvedCustomerId = customerDoc._id;
      customerSnapshot = {
        phone: customerDoc.phone,
        normalizedPhone: customerDoc.normalizedPhone,
        name: input.customer.name ?? customerDoc.name,
        customerType:
          input.customer.customerType ??
          customerDoc.customerType ??
          CustomerTypeEnum.INDIVIDUAL,
        address: input.customer.address ?? customerDoc.address,
      };
    }

    let subtotalMinor = 0;
    let totalLineDiscountsMinor = 0;
    let totalCogsMinor = 0;
    const preparedItems = [];
    const now = new Date();

    for (const reqItem of input.items) {
      const med = await MedicineModel.findOne({
        _id: reqItem.medicineId,
        $or: [
          { scope: "global", ownerId: null },
          { scope: "tenant", ownerId: user.ownerId },
        ],
      })
        .session(session)
        .lean();
      if (!med) {
        throw NotFoundException({ message: "Medicine not found" });
      }

      const stock = await PharmacyStockModel.findOne({
        ownerId: user.ownerId,
        branchId: input.branchId,
        medicineId: med._id,
      }).session(session);

      const tenantMed = await TenantMedicineSettingModel.findOne({
        ownerId: user.ownerId,
        medicineId: med._id,
      })
        .session(session)
        .lean();

      const packSellingPriceMinor =
        stock?.sellingPriceMinor ||
        tenantMed?.sellingPriceMinor ||
        med.defaultSellingPriceMinor ||
        0;
      const effectiveStripPriceOverride =
        stock?.stripSellingPriceMinor ??
        tenantMed?.stripSellingPriceMinor ??
        med.defaultStripSellingPriceMinor ??
        null;

      const resolvedLine = resolveSaleItemUnitsAndPricing({
        isStripBased: Boolean(med.isStripBased),
        stripsPerPack: med.stripsPerPack ?? 1,
        packSellingPriceMinor,
        stripSellingPriceMinor: effectiveStripPriceOverride,
        saleUnit: reqItem.saleUnit,
        saleQuantity: reqItem.saleQuantity,
        legacyQuantity: reqItem.quantity,
      });

      const baseQuantity = resolvedLine.baseQuantity;
      const unitSellingPriceMinor = resolvedLine.unitSellingPriceMinor;
      const lineGross = resolvedLine.lineGrossMinor;
      const lineDiscount = reqItem.discountMinor ?? 0;

      if (lineDiscount > lineGross) {
        throw BadRequestException({
          message: `Discount for ${med.brandName} exceeds line total`,
        });
      }

      // Enforce staff line-level discount authorization unless supervisor approval is provided
      if (
        lineDiscount > 0 &&
        user.role === RoleEnum.STAFF &&
        !input.discountApprover
      ) {
        if (!user.permissions?.canApplyDiscounts) {
          throw ForbiddenException({
            message: "You are not authorized to apply discounts",
          });
        }
        const maxAllowed = percentOf(
          lineGross,
          user.permissions.maxDiscountBps ?? 0,
        );
        if (lineDiscount > maxAllowed) {
          throw ForbiddenException({
            message: `Discount for ${med.brandName} exceeds your authorized limit`,
          });
        }
      }

      // FEFO allocation (rejects insufficient or expired stock!) — ALWAYS in integer base units
      const allocations = await allocateFefoBatches({
        session,
        ownerId: user.ownerId,
        branchId: toObjectId(input.branchId),
        medicineId: med._id,
        medicineName: med.brandName,
        requestedQty: baseQuantity,
        timezone: settings.timezone,
      });

      const balanceBefore = stock?.availableQuantity ?? 0;
      // Weighted Average Cost policy (UD-01) — cost is per base inventory unit
      const unitCostMinor =
        stock?.weightedAvgCostMinor ??
        allocations[0]?.unitCostMinor ??
        0;
      const lineCogsMinor = baseQuantity * unitCostMinor;
      const lineTotalMinor = lineGross - lineDiscount;

      subtotalMinor += lineGross;
      totalLineDiscountsMinor += lineDiscount;
      totalCogsMinor += lineCogsMinor;

      if (stock) {
        stock.lastSoldAt = now;
        await stock.save({ session });
      }
      const updatedStock = await refreshStockSummary({
        session,
        ownerId: user.ownerId,
        branchId: toObjectId(input.branchId),
        medicineId: med._id,
        timezone: settings.timezone,
      });

      if (
        updatedStock &&
        updatedStock.availableQuantity <= updatedStock.minStockThreshold
      ) {
        lowStockEvents.push({
          medicineId: med._id,
          brandName: med.brandName,
          availableQuantity: updatedStock.availableQuantity,
          threshold: updatedStock.minStockThreshold,
          suggestedReorderQty: updatedStock.suggestedReorderQty ?? 0,
        });
      }

      preparedItems.push({
        medicineId: med._id,
        medicineNameSnapshot: med.brandName,
        quantity: baseQuantity,
        saleUnit: resolvedLine.saleUnit,
        saleQuantity: resolvedLine.saleQuantity,
        stripsPerPackSnapshot: resolvedLine.stripsPerPackSnapshot,
        saleUnitPriceMinor: resolvedLine.saleUnitPriceMinor,
        unitSellingPriceMinor,
        discountMinor: lineDiscount,
        lineTotalMinor,
        unitCostMinor,
        lineCogsMinor,
        batchAllocations: allocations,
        scannedBarcode: reqItem.scannedBarcode,
        packageUnit: reqItem.packageUnit ?? resolvedLine.saleUnit,
        conversionFactor:
          resolvedLine.saleUnit === "pack"
            ? resolvedLine.stripsPerPackSnapshot
            : 1,
        balanceBefore,
        balanceAfter: Math.max(0, balanceBefore - baseQuantity),
      });
    }

    const netAfterLineDiscounts = subtotalMinor - totalLineDiscountsMinor;
    const invDisc = computeInvoiceDiscount({
      netAfterLineDiscountsMinor: netAfterLineDiscounts,
      invoiceDiscountType: input.invoiceDiscountType,
      invoiceDiscountValue: input.invoiceDiscountValue,
      invoiceDiscountMinor: input.invoiceDiscountMinor ?? 0,
    });
    const invoiceDiscount = invDisc.invoiceDiscountAmountMinor;
    const totalDiscountMinor = totalLineDiscountsMinor + invoiceDiscount;

    if (totalDiscountMinor > subtotalMinor) {
      throw BadRequestException({
        message: "Total discount cannot exceed invoice subtotal",
      });
    }

    let discountApprovedBy = null;
    const discAuth = evaluateDiscountAuthorization({
      user,
      totalDiscountMinor,
      subtotalMinor,
      defaultMaxDiscountBps: settings.defaultMaxDiscountBps ?? 1000,
    });

    if (!discAuth.authorized) {
      if (input.discountApprover?.email && input.discountApprover?.password) {
        const approver = await UserModel.findOne({
          email: input.discountApprover.email.toLowerCase().trim(),
          ownerId: user.ownerId,
          status: UserStatusEnum.ACTIVE,
        })
          .select("+passwordHash")
          .session(session);
        const canApprove =
          approver &&
          (approver.role === RoleEnum.OWNER ||
            approver.permissions?.canApproveDiscounts === true);
        const validPwd =
          canApprove &&
          (await compare({
            plaintext: input.discountApprover.password,
            hash: approver.passwordHash,
          }));
        if (!validPwd) {
          throw ForbiddenException({
            message:
              "Invalid supervisor credentials or supervisor lacks discount approval permission",
          });
        }
        discountApprovedBy = approver._id;
      } else {
        throw ForbiddenException({
          message:
            "Discount exceeds your authorized limit — supervisor approval required",
        });
      }
    }

    const isDelivery = input.invoiceType === SaleInvoiceTypeEnum.DELIVERY;
    if (
      isDelivery &&
      user.role === RoleEnum.STAFF &&
      user.permissions?.canManageDeliveryInvoices === false
    ) {
      throw ForbiddenException({
        message: "You are not authorized to create delivery sales invoices",
      });
    }

    let deliveryAssigneeId = null;
    let deliveryAssigneeSnapshot = null;
    if (isDelivery) {
      if (!input.deliveryAssigneeId) {
        throw BadRequestException({
          message: "A delivery person must be assigned for delivery invoices",
        });
      }
      const assignee = await DeliveryPersonModel.findOne({
        _id: input.deliveryAssigneeId,
        ownerId: user.ownerId,
        isActive: true,
      })
        .session(session)
        .lean();
      if (!assignee) {
        throw NotFoundException({
          message: "Selected delivery person not found or inactive",
        });
      }
      if (
        Array.isArray(assignee.branchIds) &&
        assignee.branchIds.length > 0 &&
        !assignee.branchIds.some((bid) => String(bid) === String(input.branchId))
      ) {
        throw BadRequestException({
          message: "Selected delivery person is not assigned to this branch",
        });
      }
      deliveryAssigneeId = assignee._id;
      deliveryAssigneeSnapshot = {
        deliveryPersonId: assignee._id,
        type: assignee.type,
        fullName: assignee.fullName,
        phone: assignee.phone,
        companyName: assignee.companyName ?? null,
        vehicleType: assignee.vehicleType ?? null,
        plateNumber: assignee.plateNumber ?? null,
        employeeId: assignee.employeeId ?? null,
      };
    }

    const deliveryFeeMinor = isDelivery ? (input.deliveryFeeMinor ?? 0) : 0;
    const totalMinor = subtotalMinor - totalDiscountMinor + deliveryFeeMinor;

    let settlement;
    if (isDelivery) {
      settlement = resolveDeliveryInitialSettlement({
        subtotalMinor,
        totalDiscountMinor,
        deliveryFeeMinor,
        payments: input.payments,
        cashReceivedMinor: input.cashReceivedMinor,
        applyCustomerCredit: Boolean(input.applyCustomerCredit),
        transferOverpaymentToCredit: Boolean(input.transferOverpaymentToCredit),
        allowPartialPayment: Boolean(input.allowPartialPayment),
        customerBalanceMinor: customerDoc?.balanceMinor ?? 0,
      });
    } else {
      settlement = computeSaleSettlement({
        totalMinor,
        payments: input.payments,
        legacyPaymentMethod: input.paymentMethod ?? PaymentMethodEnum.CASH,
        legacyCashReceivedMinor: input.cashReceivedMinor,
        hasCustomer: Boolean(customerDoc),
        customerBalanceMinor: customerDoc?.balanceMinor ?? 0,
        applyCustomerCredit: Boolean(input.applyCustomerCredit),
        transferOverpaymentToCredit: Boolean(input.transferOverpaymentToCredit),
        allowPartialPayment: Boolean(input.allowPartialPayment),
      });
    }
    // Delivery fee adds to expected invoice total; COGS strictly reflects medicine items only.
    const grossProfitMinor = totalMinor - totalCogsMinor;

    const [sale] = await SalesInvoiceModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: input.branchId,
          shiftId: shift._id,
          invoiceNumber,
          customerId: resolvedCustomerId,
          customerSnapshot,
          paymentMethod: settlement.paymentSummaryMethod,
          payments: settlement.recordedPayments,
          paymentStatus: settlement.paymentStatus,
          paidMinor: settlement.paidMinor,
          creditAppliedMinor: settlement.creditAppliedMinor,
          unpaidMinor: settlement.unpaidMinor,
          overpaymentCreditMinor: settlement.overpaymentCreditMinor,
          subtotalMinor,
          discountMinor: totalDiscountMinor,
          invoiceDiscountType: invDisc.invoiceDiscountType,
          invoiceDiscountValue: invDisc.invoiceDiscountValue,
          invoiceDiscountAmountMinor: invDisc.invoiceDiscountAmountMinor,
          discountReason: input.discountReason ?? null,
          discountApprovedBy,
          totalMinor,
          cashReceivedMinor: settlement.cashTenderedMinor,
          changeReturnedMinor: settlement.changeReturnedMinor,
          totalCogsMinor,
          grossProfitMinor,
          status: isDelivery
            ? SaleStatusEnum.PENDING_DELIVERY
            : SaleStatusEnum.COMPLETED,
          invoiceType: isDelivery
            ? SaleInvoiceTypeEnum.DELIVERY
            : SaleInvoiceTypeEnum.IMMEDIATE,
          deliveryStatus: isDelivery
            ? input.dispatchNow
              ? DeliveryStatusEnum.OUT_FOR_DELIVERY
              : DeliveryStatusEnum.PREPARING
            : null,
          collectionStatus: isDelivery
            ? DeliveryCollectionStatusEnum.PENDING_COLLECTION
            : null,
          stockDeducted: true,
          stockDeductedAt: now,
          dispatchedAt: isDelivery && input.dispatchNow ? now : null,
          dispatchedBy: isDelivery && input.dispatchNow ? user._id : null,
          deliveryAssigneeId,
          deliveryAssigneeSnapshot,
          deliveryAddress: isDelivery
            ? input.deliveryAddress?.trim() || customerSnapshot?.address || null
            : null,
          deliveryPhone: isDelivery
            ? input.deliveryPhone?.trim() || customerSnapshot?.phone || null
            : null,
          deliveryFeeMinor,
          deliveryNotes: isDelivery ? input.deliveryNotes?.trim() || null : null,
          deliveryTimeline: isDelivery
            ? [
                {
                  status: DeliveryStatusEnum.PREPARING,
                  at: now,
                  by: user._id,
                  note: input.deliveryNotes?.trim() || null,
                },
                ...(input.dispatchNow
                  ? [
                      {
                        status: DeliveryStatusEnum.OUT_FOR_DELIVERY,
                        at: now,
                        by: user._id,
                        note: "Order confirmed & dispatched immediately",
                      },
                    ]
                  : []),
              ]
            : [],
          notes: input.notes,
          ...(input.prescriptionScanId
            ? { prescriptionScanId: input.prescriptionScanId }
            : {}),
          idempotencyKey: input.idempotencyKey,
          cashierId: user._id,
          soldAt: now,
        },
      ],
      { session },
    );

    if (input.prescriptionScanId) {
      const linkedScan = await PrescriptionScanModel.findOneAndUpdate(
        {
          _id: input.prescriptionScanId,
          ownerId: user.ownerId,
          branchId: input.branchId,
          salesInvoiceId: null,
        },
        {
          $set: {
            salesInvoiceId: sale._id,
            status: "invoiced",
          },
        },
        { new: true, session },
      );
      if (!linkedScan) {
        throw ConflictException({
          message:
            "This prescription scan is invalid or has already been converted to a sales invoice",
        });
      }
    }

    await SalesInvoiceItemModel.create(
      preparedItems.map((it) => ({
        ownerId: user.ownerId,
        branchId: input.branchId,
        salesInvoiceId: sale._id,
        medicineId: it.medicineId,
        medicineNameSnapshot: it.medicineNameSnapshot,
        quantity: it.quantity,
        saleUnit: it.saleUnit,
        saleQuantity: it.saleQuantity,
        stripsPerPackSnapshot: it.stripsPerPackSnapshot,
        saleUnitPriceMinor: it.saleUnitPriceMinor,
        unitSellingPriceMinor: it.unitSellingPriceMinor,
        discountMinor: it.discountMinor,
        lineTotalMinor: it.lineTotalMinor,
        unitCostMinor: it.unitCostMinor,
        lineCogsMinor: it.lineCogsMinor,
        batchAllocations: it.batchAllocations,
        scannedBarcode: it.scannedBarcode,
        packageUnit: it.packageUnit,
        conversionFactor: it.conversionFactor,
        soldAt: now,
      })),
      { session, ordered: true },
    );

    // Record stock movements per batch allocation
    const movements = [];
    for (const it of preparedItems) {
      let running = it.balanceBefore;
      for (const alloc of it.batchAllocations) {
        movements.push({
          ownerId: user.ownerId,
          branchId: input.branchId,
          medicineId: it.medicineId,
          batchId: alloc.batchId,
          type: StockMovementTypeEnum.SALE_OUT,
          quantityDelta: -alloc.quantity,
          unitCostMinor: it.unitCostMinor,
          totalCostMinor: -(alloc.quantity * it.unitCostMinor),
          balanceBefore: running,
          balanceAfter: Math.max(0, running - alloc.quantity),
          referenceType: "sales_invoice",
          referenceId: sale._id,
          reason: `POS Sale ${invoiceNumber}`,
          performedBy: user._id,
        });
        running = Math.max(0, running - alloc.quantity);
      }
    }
    await StockMovementModel.create(movements, { session, ordered: true });

    // Record immutable per-method SalePayment records (Cash, Wallet, Bank Transfer, Visa)
    if (settlement.recordedPayments.length > 0) {
      await SalePaymentModel.create(
        settlement.recordedPayments.map((p, pIdx) => ({
          ownerId: user.ownerId,
          branchId: input.branchId,
          shiftId: shift._id,
          salesInvoiceId: sale._id,
          customerId: resolvedCustomerId,
          kind: "sale",
          direction: "in",
          paymentMethod: p.paymentMethod,
          amountMinor: p.amountMinor,
          referenceNumber: p.referenceNumber ?? null,
          recordedBy: user._id,
          recordedAt: now,
          idempotencyKey: input.idempotencyKey
            ? `${input.idempotencyKey}:p${pIdx}`
            : null,
        })),
        { session, ordered: true },
      );
    }

    // STRICT CASH DRAWER ISOLATION: Only physical cash enters CashTransactionModel
    if (settlement.netCashInDrawerMinor > 0) {
      await CashTransactionModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: input.branchId,
            shiftId: shift._id,
            type: CashTransactionTypeEnum.SALE,
            direction: CashDirectionEnum.IN,
            paymentMethod: PaymentMethodEnum.CASH,
            amountMinor: settlement.netCashInDrawerMinor,
            referenceType: "sales_invoice",
            referenceId: sale._id,
            description: `Sale ${invoiceNumber} (Cash portion)`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    // Update shift running totals (cash & non-cash tracked separately)
    const walletMinor = settlement.recordedPayments
      .filter((p) => p.paymentMethod === PaymentMethodEnum.WALLET)
      .reduce((s, p) => s + p.amountMinor, 0);
    const bankMinor = settlement.recordedPayments
      .filter((p) => p.paymentMethod === PaymentMethodEnum.BANK_TRANSFER)
      .reduce((s, p) => s + p.amountMinor, 0);
    const visaMinor = settlement.recordedPayments
      .filter((p) => p.paymentMethod === PaymentMethodEnum.VISA)
      .reduce((s, p) => s + p.amountMinor, 0);

    await ShiftModel.updateOne(
      { _id: shift._id },
      {
        $inc: {
          cashSalesTotalMinor: settlement.netCashInDrawerMinor,
          walletSalesTotalMinor: walletMinor,
          bankTransferSalesTotalMinor: bankMinor,
          visaSalesTotalMinor: visaMinor,
          salesCount: 1,
        },
      },
      { session },
    );

    // Update customer balance & write auditable ledger entries atomically
    if (customerDoc && settlement.ledgerDeltaMinor !== 0) {
      let runningBal = customerDoc.balanceMinor ?? 0;
      const ledgerDocs = [];
      if (settlement.creditAppliedMinor > 0) {
        const nextBal = runningBal - settlement.creditAppliedMinor;
        ledgerDocs.push({
          ownerId: user.ownerId,
          branchId: input.branchId,
          customerId: customerDoc._id,
          entryType: CustomerLedgerTypeEnum.CREDIT_APPLIED,
          deltaMinor: -settlement.creditAppliedMinor,
          previousBalanceMinor: runningBal,
          newBalanceMinor: nextBal,
          salesInvoiceId: sale._id,
          description: `Credit applied on invoice ${invoiceNumber}`,
          performedBy: user._id,
        });
        runningBal = nextBal;
      }
      if (!isDelivery && settlement.unpaidMinor > 0) {
        const nextBal = runningBal - settlement.unpaidMinor;
        ledgerDocs.push({
          ownerId: user.ownerId,
          branchId: input.branchId,
          customerId: customerDoc._id,
          entryType: CustomerLedgerTypeEnum.SALE_CHARGE,
          deltaMinor: -settlement.unpaidMinor,
          previousBalanceMinor: runningBal,
          newBalanceMinor: nextBal,
          salesInvoiceId: sale._id,
          description: `Unpaid balance transferred from invoice ${invoiceNumber}`,
          performedBy: user._id,
        });
        runningBal = nextBal;
      }
      if (settlement.overpaymentCreditMinor > 0) {
        const nextBal = runningBal + settlement.overpaymentCreditMinor;
        ledgerDocs.push({
          ownerId: user.ownerId,
          branchId: input.branchId,
          customerId: customerDoc._id,
          entryType: CustomerLedgerTypeEnum.OVERPAYMENT_CREDIT,
          deltaMinor: settlement.overpaymentCreditMinor,
          previousBalanceMinor: runningBal,
          newBalanceMinor: nextBal,
          salesInvoiceId: sale._id,
          description: `Overpayment stored as credit from invoice ${invoiceNumber}`,
          performedBy: user._id,
        });
        runningBal = nextBal;
      }
      if (ledgerDocs.length) {
        await CustomerLedgerModel.create(ledgerDocs, { session, ordered: true });
      }
      customerDoc.balanceMinor = runningBal;
      customerDoc.lastTransactionAt = now;
      await customerDoc.save({ session });
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: input.branchId,
      action: ActivityActionEnum.SALE_CREATED,
      entityType: "sales_invoice",
      entityId: sale._id,
      newValues: {
        invoiceNumber,
        totalMinor,
        paymentMethod: settlement.paymentSummaryMethod,
        paymentStatus: settlement.paymentStatus,
        paidMinor: settlement.paidMinor,
        unpaidMinor: settlement.unpaidMinor,
        creditAppliedMinor: settlement.creditAppliedMinor,
        itemsCount: preparedItems.length,
      },
      ip,
      session,
    });

    return sale._id;
  });

  // Non-blocking predictive stock forecast recalculation & state-transition alerts
  await scheduleForecastRecalculation({
    ownerId: user.ownerId,
    pairs: (input.items ?? []).map((it) => ({
      branchId: input.branchId,
      medicineId: it.medicineId,
    })),
  });

  const savedSale = await getSale(createdId, user);

  // Non-blocking tenant-isolated WhatsApp customer confirmation (never rolls back sale)
  setImmediate(async () => {
    try {
      const custId = savedSale?.customerId?._id ?? savedSale?.customerId ?? null;
      const customerDoc = custId
        ? await CustomerModel.findOne({ _id: custId, ownerId: user.ownerId })
            .select("_id name phone whatsappOptOut")
            .lean()
        : null;
      if (savedSale?.invoiceType === SaleInvoiceTypeEnum.DELIVERY) {
        await dispatchDeliveryWhatsappNotification({
          ownerId: user.ownerId,
          sale: savedSale,
          customer: customerDoc,
          deliveryStatus: savedSale.deliveryStatus || DeliveryStatusEnum.PREPARING,
        });
      } else if (customerDoc) {
        await dispatchSalesInvoiceWhatsappNotification({
          ownerId: user.ownerId,
          sale: savedSale,
          customer: customerDoc,
        });
      }
    } catch {
      /* non-blocking */
    }
  });

  return { sale: savedSale, duplicate: false };
};

export const listSales = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["soldAt", "totalMinor", "invoiceNumber"],
    defaultSort: "soldAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;
  if (query.shiftId) filter.shiftId = query.shiftId;
  if (query.cashierId && user.role === RoleEnum.OWNER) {
    filter.cashierId = query.cashierId;
  }
  if (query.status) filter.status = query.status;
  if (query.invoiceType) filter.invoiceType = query.invoiceType;
  if (query.deliveryStatus) filter.deliveryStatus = query.deliveryStatus;
  if (query.collectionStatus) filter.collectionStatus = query.collectionStatus;
  if (query.from || query.to) {
    filter.soldAt = {};
    if (query.from) filter.soldAt.$gte = combineDateTime(query.from);
    if (query.to) filter.soldAt.$lte = combineDateTime(query.to, "23:59");
  }
  if (query.search) {
    filter.invoiceNumber = new RegExp(escapeRegex(query.search.trim()), "i");
  }

  const [rows, total] = await Promise.all([
    SalesInvoiceModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("cashierId", "fullName")
      .populate("dispatchedBy", "fullName")
      .lean(),
    SalesInvoiceModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map((r) => serializeSale(r, [], user.role)),
    meta: buildMeta({ ...p, total }),
  };
};

export const getSale = async (id, user) => {
  const sale = await SalesInvoiceModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  })
    .populate("branchId", "name address phone receiptHeader receiptFooter")
    .populate("cashierId", "fullName")
    .populate("dispatchedBy", "fullName")
    .lean();
  if (!sale) throw NotFoundException({ message: "Sales invoice not found" });
  await assertBranchAccess(user, sale.branchId._id ?? sale.branchId, {
    requireActive: false,
  });

  const [items, returns, deliveryCollections] = await Promise.all([
    SalesInvoiceItemModel.find({ salesInvoiceId: sale._id })
      .populate("medicineId", "barcode brandName")
      .lean(),
    SalesReturnModel.find({ salesInvoiceId: sale._id })
      .sort({ returnedAt: -1 })
      .populate("processedBy", "fullName")
      .lean(),
    sale.invoiceType === SaleInvoiceTypeEnum.DELIVERY
      ? DeliveryCollectionModel.find({ salesInvoiceId: sale._id })
          .sort({ reconciledAt: -1 })
          .populate("reconciledBy", "fullName")
          .populate("overCollectionApprovedBy", "fullName")
          .lean()
      : Promise.resolve([]),
  ]);

  const reversedIds = new Set(
    deliveryCollections
      .filter((c) => c.reversesCollectionId)
      .map((c) => String(c.reversesCollectionId)),
  );

  return {
    ...serializeSale(sale, items, user.role),
    returns: returns.map((r) => serializeReturn(r, [], user.role)),
    deliveryCollections: deliveryCollections.map((c) => ({
      ...c,
      isReversed: reversedIds.has(String(c._id)),
    })),
  };
};

/**
 * Verify original Sales Invoice + Customer Phone prior to creating a Customer Sales Return.
 * Enforces tenant isolation, branch access, customer phone match, and anonymous-return policy.
 */
export const verifySalesReturnEligibility = async (
  { invoiceNumber, customerPhone },
  user,
) => {
  const sale = await SalesInvoiceModel.findOne({
    ownerId: user.ownerId,
    invoiceNumber: new RegExp(`^${escapeRegex(invoiceNumber.trim())}$`, "i"),
  })
    .populate("branchId", "name")
    .populate("cashierId", "fullName")
    .lean();

  if (!sale) {
    throw NotFoundException({
      message: "Original sales invoice was not found",
    });
  }
  await assertBranchAccess(user, sale.branchId._id ?? sale.branchId, {
    requireActive: false,
  });

  const settings = await getTenantSettings(user.ownerId);
  const invPhoneNorm = sale.customerSnapshot?.normalizedPhone;
  if (invPhoneNorm) {
    const providedNorm = customerPhone ? normalizePhoneNumber(customerPhone) : "";
    if (!providedNorm || providedNorm !== invPhoneNorm) {
      throw BadRequestException({
        message: "Customer phone number does not match the original sales invoice",
      });
    }
  } else if (settings.allowAnonymousReturns === false) {
    throw ForbiddenException({
      message:
        "Returns for anonymous invoices without a linked customer are disabled by pharmacy policy",
    });
  }

  const items = await SalesInvoiceItemModel.find({
    salesInvoiceId: sale._id,
    ownerId: user.ownerId,
  })
    .populate("medicineId", "brandName brandNameAr barcode")
    .lean();

  return {
    verified: true,
    invoice: serializeSale(sale, items, user.role),
    returnableItems: items.map((it) => ({
      salesInvoiceItemId: it._id,
      medicineId: it.medicineId?._id ?? it.medicineId,
      medicineName: it.medicineNameSnapshot,
      quantity: it.quantity,
      returnedQuantity: it.returnedQuantity,
      remainingReturnable: Math.max(0, it.quantity - it.returnedQuantity),
      saleUnit: it.saleUnit ?? "pack",
      saleQuantity: it.saleQuantity ?? it.quantity,
      stripsPerPackSnapshot: it.stripsPerPackSnapshot ?? 1,
      unitSellingPriceMinor: it.unitSellingPriceMinor,
      saleUnitPriceMinor: it.saleUnitPriceMinor ?? it.unitSellingPriceMinor,
      lineTotalMinor: it.lineTotalMinor,
    })),
  };
};

/**
 * Pure helper that pairs serialized sales invoices with their eligible returnable
 * items (`remainingReturnable > 0`) matching the active medicine/barcode filter.
 * Exported for unit testing.
 */
export const buildReturnableMatches = (
  serializedSales,
  {
    hasItemFilter = false,
    matchedMedicineIdSet = null,
    legacyUniqueBarcodes = null,
    textRegex = null,
    barcodeRegex = null,
  } = {},
) => {
  const matches = [];
  for (const invoice of serializedSales) {
    const allItems = invoice.items ?? [];
    const returnableItems = allItems.filter(
      (it) => Math.max(0, (it.quantity ?? 0) - (it.returnedQuantity ?? 0)) > 0,
    );
    if (!returnableItems.length) continue;

    let matchedItems = returnableItems;
    if (hasItemFilter) {
      matchedItems = returnableItems.filter((it) => {
        const medId = String(it.medicineId ?? "");
        if (matchedMedicineIdSet && matchedMedicineIdSet.has(medId)) return true;
        const scanned = String(it.scannedBarcode ?? "").trim();
        const itemBarcode = String(it.barcode ?? "").trim();
        if (legacyUniqueBarcodes && legacyUniqueBarcodes.size > 0) {
          if (
            (scanned && legacyUniqueBarcodes.has(scanned)) ||
            (itemBarcode && legacyUniqueBarcodes.has(itemBarcode))
          ) {
            return true;
          }
        }
        if (barcodeRegex) {
          if (
            (scanned && barcodeRegex.test(scanned)) ||
            (itemBarcode && barcodeRegex.test(itemBarcode))
          ) {
            return true;
          }
        }
        if (textRegex && it.medicineName && textRegex.test(it.medicineName)) {
          return true;
        }
        return false;
      });
    }

    if (!matchedItems.length) continue;
    matches.push({ invoice, matchedItems });
  }
  return matches;
};

/**
 * Phase 4.1 + Return Search Upgrade:
 * Search finalized historical sales invoices for return by persistent `medicineId`,
 * multilingual `medicineName` (EN/AR + active ingredient/generic/concentration),
 * exact/partial `barcode`, `invoiceNumber`, `customerId`, `customerPhone`, and date range.
 * Strictly tenant- and branch-isolated; excludes fully returned items/invoices.
 */
export const searchSalesForReturn = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["soldAt", "totalMinor"],
    defaultSort: "soldAt:desc",
    maxLimit: 50,
  });

  const emptyResult = () => ({
    count: 0,
    matches: [],
    data: [],
    meta: buildMeta({ ...p, total: 0 }),
  });

  const saleAndClauses = [
    {
      ownerId: user.ownerId,
      status: { $ne: SaleStatusEnum.FULLY_RETURNED },
    },
  ];
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) saleAndClauses.push({ branchId: branchScope });
  if (query.customerId) {
    saleAndClauses.push({ customerId: toObjectId(query.customerId) });
  }
  if (query.invoiceNumber) {
    saleAndClauses.push({
      invoiceNumber: new RegExp(escapeRegex(query.invoiceNumber.trim()), "i"),
    });
  }
  if (query.customerPhone) {
    const rawPhone = query.customerPhone.trim();
    const normPhone = normalizePhoneNumber(rawPhone);
    const phoneOr = [
      { "customerSnapshot.phone": new RegExp(escapeRegex(rawPhone), "i") },
    ];
    if (normPhone) {
      phoneOr.push({
        "customerSnapshot.normalizedPhone": new RegExp(
          escapeRegex(normPhone),
          "i",
        ),
      });
    }
    saleAndClauses.push({ $or: phoneOr });
  }
  if (query.from || query.to) {
    const soldAtRange = {};
    if (query.from) soldAtRange.$gte = combineDateTime(query.from);
    if (query.to) soldAtRange.$lte = combineDateTime(query.to, "23:59");
    saleAndClauses.push({ soldAt: soldAtRange });
  }

  const catalogScope = {
    $or: [
      { scope: "global", ownerId: null },
      { scope: "tenant", ownerId: user.ownerId },
    ],
  };
  const barcodeScope = { $or: [{ ownerId: null }, { ownerId: user.ownerId }] };

  const selectedMedicineId = query.medicineId ? String(query.medicineId).trim() : "";
  const barcodeTerm = (query.barcode || "").trim();
  const medicineNameTerm = (query.medicineName || "").trim();
  const genericQ = (query.q || "").trim();
  const textTerm = medicineNameTerm || genericQ;

  const hasStrictItemFilter = Boolean(
    selectedMedicineId || barcodeTerm || medicineNameTerm,
  );
  const hasAnyItemFilter = Boolean(hasStrictItemFilter || genericQ);

  let matchedMedicineIdSet = null;
  let legacyUniqueBarcodes = null;
  let textRegex = null;
  let barcodeRegex = null;

  if (hasAnyItemFilter) {
    const itemMatchClauses = [];

    if (selectedMedicineId) {
      const selectedObjId = toObjectId(selectedMedicineId);
      matchedMedicineIdSet = new Set([selectedMedicineId]);
      itemMatchClauses.push({ medicineId: selectedObjId });

      // Safe legacy compatibility: include scannedBarcode matches ONLY for barcodes
      // uniquely assigned to this medicine (never cross-match ambiguous/duplicate barcodes)
      const [medDoc, medAltBarcodes] = await Promise.all([
        MedicineModel.findOne({ _id: selectedObjId, ...catalogScope })
          .select("_id barcode")
          .lean(),
        MedicineBarcodeModel.find({
          medicineId: selectedObjId,
          isActive: { $ne: false },
          ...barcodeScope,
        })
          .select("barcode")
          .lean(),
      ]);

      const candidateBarcodes = [
        ...new Set(
          [
            medDoc?.barcode,
            ...medAltBarcodes.map((b) => b.barcode),
          ]
            .map((v) => String(v ?? "").trim())
            .filter(Boolean),
        ),
      ];

      if (candidateBarcodes.length) {
        const [otherPrimary, otherAlt] = await Promise.all([
          MedicineModel.find({
            _id: { $ne: selectedObjId },
            barcode: { $in: candidateBarcodes },
            ...catalogScope,
          })
            .select("barcode")
            .lean(),
          MedicineBarcodeModel.find({
            medicineId: { $ne: selectedObjId },
            barcode: { $in: candidateBarcodes },
            isActive: { $ne: false },
            ...barcodeScope,
          })
            .select("barcode")
            .lean(),
        ]);
        const sharedSet = new Set([
          ...otherPrimary.map((d) => String(d.barcode ?? "").trim()),
          ...otherAlt.map((d) => String(d.barcode ?? "").trim()),
        ]);
        const uniqueList = candidateBarcodes.filter((bc) => !sharedSet.has(bc));
        if (uniqueList.length) {
          legacyUniqueBarcodes = new Set(uniqueList);
          itemMatchClauses.push({ scannedBarcode: { $in: uniqueList } });
        }
      }
    } else {
      const bcTermForSearch = barcodeTerm || genericQ;
      const bcClause = bcTermForSearch
        ? buildBarcodeMatchClause("barcode", bcTermForSearch)
        : null;
      const scannedBcClause = bcTermForSearch
        ? buildBarcodeMatchClause("scannedBarcode", bcTermForSearch)
        : null;
      const medTextClause = textTerm
        ? buildMultiFieldTextClause(textTerm, [
            "brandName",
            "brandNameAr",
            "genericName",
            "alternativeNames",
            "activeIngredient",
            "concentration",
          ])
        : null;

      if (textTerm) {
        textRegex = buildMultilingualRegex(textTerm);
      }
      if (barcodeTerm) {
        const parsedBc = parseScannedBarcode(barcodeTerm);
        const bcNeedle = parsedBc.barcode || barcodeTerm;
        barcodeRegex = new RegExp(escapeRegex(bcNeedle), "i");
      }

      const medOr = [
        ...(bcClause ? [bcClause] : []),
        ...(medTextClause ? [medTextClause] : []),
      ];

      const [altHits, medHits] = await Promise.all([
        bcClause
          ? MedicineBarcodeModel.find({
              ...bcClause,
              isActive: { $ne: false },
              ...barcodeScope,
            })
              .select("medicineId")
              .limit(100)
              .lean()
          : [],
        medOr.length
          ? MedicineModel.find({
              $and: [catalogScope, { $or: medOr }],
            })
              .select("_id")
              .limit(100)
              .lean()
          : [],
      ]);

      matchedMedicineIdSet = new Set([
        ...altHits.map((a) => String(a.medicineId)),
        ...medHits.map((m) => String(m._id)),
      ]);
      const matchedMedicineIds = [...matchedMedicineIdSet].map((id) =>
        toObjectId(id),
      );

      if (matchedMedicineIds.length) {
        itemMatchClauses.push({ medicineId: { $in: matchedMedicineIds } });
      }
      if (scannedBcClause) {
        itemMatchClauses.push(scannedBcClause);
      }
      if (textRegex) {
        itemMatchClauses.push({ medicineNameSnapshot: textRegex });
      }
    }

    const matchingItems = itemMatchClauses.length
      ? await SalesInvoiceItemModel.find({
          ownerId: user.ownerId,
          ...(branchScope ? { branchId: branchScope } : {}),
          $expr: {
            $gt: ["$quantity", { $ifNull: ["$returnedQuantity", 0] }],
          },
          $or: itemMatchClauses,
        })
          .select("salesInvoiceId")
          .sort({ soldAt: -1 })
          .limit(500)
          .lean()
      : [];

    const invoiceIdsFromItems = [
      ...new Set(matchingItems.map((i) => String(i.salesInvoiceId))),
    ].map((id) => toObjectId(id));

    if (hasStrictItemFilter) {
      if (!invoiceIdsFromItems.length) {
        return emptyResult();
      }
      saleAndClauses.push({ _id: { $in: invoiceIdsFromItems } });
    } else if (genericQ) {
      const qInvRx = new RegExp(escapeRegex(genericQ), "i");
      saleAndClauses.push({
        $or: [
          { invoiceNumber: qInvRx },
          ...(invoiceIdsFromItems.length
            ? [{ _id: { $in: invoiceIdsFromItems } }]
            : []),
        ],
      });
    }
  }

  const saleFilter =
    saleAndClauses.length === 1 ? saleAndClauses[0] : { $and: saleAndClauses };

  const [sales, total] = await Promise.all([
    SalesInvoiceModel.find(saleFilter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("cashierId", "fullName")
      .lean(),
    SalesInvoiceModel.countDocuments(saleFilter),
  ]);

  if (!sales.length) {
    return emptyResult();
  }

  const items = await SalesInvoiceItemModel.find({
    salesInvoiceId: { $in: sales.map((s) => s._id) },
    ownerId: user.ownerId,
  })
    .populate("medicineId", "brandName brandNameAr barcode")
    .lean();

  const itemsBySale = new Map();
  for (const it of items) {
    const k = String(it.salesInvoiceId);
    const arr = itemsBySale.get(k) ?? [];
    arr.push(it);
    itemsBySale.set(k, arr);
  }

  const serializedSales = sales.map((s) =>
    serializeSale(s, itemsBySale.get(String(s._id)) ?? [], user.role),
  );

  // If generic `q` matched an invoice by invoiceNumber directly, keep all its returnable items
  const matches = buildReturnableMatches(serializedSales, {
    hasItemFilter: hasStrictItemFilter,
    matchedMedicineIdSet,
    legacyUniqueBarcodes,
    textRegex,
    barcodeRegex,
  });

  const data = matches.map((m) => m.invoice);

  return {
    count: matches.length,
    matches,
    data,
    meta: buildMeta({ ...p, total }),
  };
};

export const getSalesReturn = async (id, user) => {
  const ret = await SalesReturnModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  })
    .populate("salesInvoiceId", "invoiceNumber")
    .populate("branchId", "name address phone")
    .populate("processedBy", "fullName")
    .lean();
  if (!ret) throw NotFoundException({ message: "Sales return not found" });
  await assertBranchAccess(user, ret.branchId?._id ?? ret.branchId, {
    requireActive: false,
  });
  const items = await SalesReturnItemModel.find({
    salesReturnId: ret._id,
    ownerId: user.ownerId,
  })
    .populate("medicineId", "brandName brandNameAr")
    .lean();
  return serializeReturn(ret, items, user.role);
};

/**
 * Pure delivery return financial settlement calculator:
 * - For unpaid or partially-paid delivery invoices, returned value offsets `unpaidMinor` FIRST.
 * - Only the excess beyond unpaid balance (i.e. already collected money) is eligible for monetary/credit refund.
 * - Prevents issuing bogus cash drawer refunds for uncollected delivery invoices!
 */
export const computeDeliveryReturnSettlement = ({
  isDelivery = false,
  totalReturnValueMinor = 0,
  currentUnpaidMinor = 0,
  paidMinor = 0,
  requestedCreditRefundMinor = 0,
}) => {
  const retVal = Math.max(0, Math.trunc(totalReturnValueMinor || 0));
  const unpaid = Math.max(0, Math.trunc(currentUnpaidMinor || 0));
  const paid = Math.max(0, Math.trunc(paidMinor || 0));
  const reqCredit = Math.max(0, Math.trunc(requestedCreditRefundMinor || 0));

  const unpaidOffsetMinor = isDelivery ? Math.min(retVal, unpaid) : 0;
  const maxRefundableMinor = isDelivery
    ? Math.min(retVal - unpaidOffsetMinor, paid)
    : retVal;
  const creditRefundMinor = Math.min(reqCredit, maxRefundableMinor);
  const monetaryRefundDue = Math.max(0, maxRefundableMinor - creditRefundMinor);
  const nextUnpaidMinor = Math.max(0, unpaid - unpaidOffsetMinor);

  return {
    unpaidOffsetMinor,
    actualRefundMinor: creditRefundMinor + monetaryRefundDue,
    creditRefundMinor,
    monetaryRefundDue,
    nextUnpaidMinor,
  };
};

/**
 * Atomic Full/Partial Sales Return supporting Cash, Wallet, Bank Transfer, Visa,
 * Mixed Refunds, and Customer Account Credit with original payment method verification.
 */
export const createReturn = async (input, user, ip) => {
  if (input.idempotencyKey) {
    const existing = await SalesReturnModel.findOne({
      processedBy: user._id,
      idempotencyKey: input.idempotencyKey,
    }).lean();
    if (existing) {
      const items = await SalesReturnItemModel.find({
        salesReturnId: existing._id,
      })
        .populate("medicineId", "brandName")
        .lean();
      return serializeReturn(existing, items, user.role);
    }
  }

  const origSale = await SalesInvoiceModel.findOne({
    _id: input.salesInvoiceId,
    ownerId: user.ownerId,
  }).lean();
  if (!origSale) throw NotFoundException({ message: "Original sales invoice not found" });
  await assertBranchAccess(user, origSale.branchId, { requireActive: true });

  const settings = await getTenantSettings(user.ownerId);

  // Verify customer phone if supplied or enforce anonymous-return policy (exempt failed delivery returns)
  const invPhoneNorm = origSale.customerSnapshot?.normalizedPhone;
  if (invPhoneNorm && input.customerPhone) {
    if (normalizePhoneNumber(input.customerPhone) !== invPhoneNorm) {
      throw BadRequestException({
        message: "Customer phone number does not match the original sales invoice",
      });
    }
  } else if (
    !invPhoneNorm &&
    !input.isDeliveryFailureReturn &&
    settings.allowAnonymousReturns === false
  ) {
    throw ForbiddenException({
      message:
        "Returns for anonymous invoices without a linked customer are disabled by pharmacy policy",
    });
  }
  const seq = await nextSequence(`return_${user.ownerId}`);
  const returnNumber = `RET-${String(seq).padStart(6, "0")}`;

  const createdReturnId = await runInTransaction(async (session) => {
    const shift = await ShiftModel.findOne({
      ownerId: user.ownerId,
      branchId: origSale.branchId,
      status: ShiftStatusEnum.OPEN,
    }).session(session);
    if (!shift) {
      throw BadRequestException({
        message: "An active open shift is required on this branch to process a cash refund",
      });
    }

    let totalRefundMinor = 0;
    let restockedCogsMinor = 0;
    let lossCogsMinor = 0;
    const returnItemsPayload = [];
    const movements = [];
    const quarantinedInspections = [];

    for (const reqItem of input.items) {
      const origItem = await SalesInvoiceItemModel.findOne({
        _id: reqItem.salesInvoiceItemId,
        salesInvoiceId: origSale._id,
        ownerId: user.ownerId,
      }).session(session);
      if (!origItem) {
        throw NotFoundException({ message: "Original sale item not found" });
      }
      const origStripsSnap = Math.max(1, origItem.stripsPerPackSnapshot ?? 1);
      const effectiveReturnUnit =
        reqItem.returnUnit ??
        (origStripsSnap > 1 ? "strip" : origItem.saleUnit ?? "pack");
      if (effectiveReturnUnit === "strip" && origStripsSnap <= 1) {
        throw BadRequestException({
          message: `${origItem.medicineNameSnapshot} is not strip-based and cannot be returned by strip`,
        });
      }
      const returnUnitQty = reqItem.returnUnitQuantity ?? reqItem.quantity;
      const returnBaseUnits =
        reqItem.returnUnit === "pack" && origStripsSnap > 1
          ? returnUnitQty * origStripsSnap
          : returnUnitQty;

      const remainingReturnable = origItem.quantity - origItem.returnedQuantity;
      if (returnBaseUnits > remainingReturnable) {
        throw BadRequestException({
          message: `Cannot return ${returnBaseUnits} units of ${origItem.medicineNameSnapshot} (max returnable: ${remainingReturnable})`,
        });
      }

      origItem.returnedQuantity += returnBaseUnits;
      await origItem.save({ session });

      // Proportionally reflect any invoice-level discount
      const invoiceRatioNum = origSale.totalMinor;
      const invoiceRatioDen =
        origSale.subtotalMinor - (origSale.discountMinor - (origSale.subtotalMinor - origSale.totalMinor)) ||
        origSale.totalMinor;
      let lineRefund = computeReturnLineRefund({
        origLineTotalMinor: origItem.lineTotalMinor,
        origQuantity: origItem.quantity,
        returnQuantity: returnBaseUnits,
      });
      if (invoiceRatioDen > 0 && invoiceRatioNum < invoiceRatioDen) {
        lineRefund = Number(
          (BigInt(lineRefund) * BigInt(invoiceRatioNum)) / BigInt(invoiceRatioDen),
        );
      }

      totalRefundMinor += lineRefund;
      const cogsPortion = returnBaseUnits * origItem.unitCostMinor;
      let restockedBatchId;

      if (reqItem.condition === ReturnConditionEnum.SELLABLE) {
        restockedCogsMinor += cogsPortion;
        // Restock into the latest-expiring original batch
        const targetAlloc =
          origItem.batchAllocations?.[origItem.batchAllocations.length - 1];
        if (targetAlloc) {
          const batch = await StockBatchModel.findOneAndUpdate(
            { _id: targetAlloc.batchId, ownerId: user.ownerId },
            {
              $inc: { remainingQuantity: returnBaseUnits },
              $set: { status: BatchStatusEnum.ACTIVE },
            },
            { new: true, session },
          );
          restockedBatchId = batch?._id;
        }

        const stock = await PharmacyStockModel.findOne({
          ownerId: user.ownerId,
          branchId: origSale.branchId,
          medicineId: origItem.medicineId,
        }).session(session);
        const before = stock?.availableQuantity ?? 0;

        if (stock) {
          stock.weightedAvgCostMinor = computeWeightedAverageCost({
            existingQty: before,
            existingAvgCostMinor: stock.weightedAvgCostMinor,
            incomingQty: returnBaseUnits,
            incomingTotalCostMinor: cogsPortion,
          });
          await stock.save({ session });
        }

        await refreshStockSummary({
          session,
          ownerId: user.ownerId,
          branchId: origSale.branchId,
          medicineId: origItem.medicineId,
          timezone: settings.timezone,
        });

        movements.push({
          ownerId: user.ownerId,
          branchId: origSale.branchId,
          medicineId: origItem.medicineId,
          batchId: restockedBatchId,
          type: StockMovementTypeEnum.RETURN_IN,
          quantityDelta: returnBaseUnits,
          unitCostMinor: origItem.unitCostMinor,
          totalCostMinor: cogsPortion,
          balanceBefore: before,
          balanceAfter: before + returnBaseUnits,
          referenceType: "sales_return",
          reason: `Return ${returnNumber} (sellable): ${input.reason}`,
          performedBy: user._id,
        });
      } else if (reqItem.condition === ReturnConditionEnum.QUARANTINED) {
        // Quarantined / Pending Inspection: NEVER enters sellable stock until inspected!
        const targetAlloc =
          origItem.batchAllocations?.[origItem.batchAllocations.length - 1];
        quarantinedInspections.push({
          ownerId: user.ownerId,
          branchId: origSale.branchId,
          medicineId: origItem.medicineId,
          targetBatchId: targetAlloc?.batchId ?? null,
          quantity: returnBaseUnits,
          unitCostMinor: origItem.unitCostMinor,
          status: "pending",
        });
      } else {
        // Damaged, expired, or opened: do NOT return to sellable inventory
        lossCogsMinor += cogsPortion;
        const stock = await PharmacyStockModel.findOne({
          ownerId: user.ownerId,
          branchId: origSale.branchId,
          medicineId: origItem.medicineId,
        })
          .session(session)
          .lean();
        const curQty = stock?.availableQuantity ?? 0;

        movements.push({
          ownerId: user.ownerId,
          branchId: origSale.branchId,
          medicineId: origItem.medicineId,
          type: StockMovementTypeEnum.RETURN_DAMAGED_LOSS,
          quantityDelta: 0,
          unitCostMinor: origItem.unitCostMinor,
          totalCostMinor: -cogsPortion,
          balanceBefore: curQty,
          balanceAfter: curQty,
          referenceType: "sales_return",
          reason: `Return ${returnNumber} (${reqItem.condition}): ${input.reason}`,
          performedBy: user._id,
        });
      }

      returnItemsPayload.push({
        ownerId: user.ownerId,
        branchId: origSale.branchId,
        salesInvoiceItemId: origItem._id,
        medicineId: origItem.medicineId,
        quantity: returnBaseUnits,
        returnUnit: effectiveReturnUnit,
        returnUnitQuantity: returnUnitQty,
        condition: reqItem.condition,
        refundAmountMinor: lineRefund,
        unitCostMinor: origItem.unitCostMinor,
        restockedBatchId,
      });
    }

    // Resolve refund payment lines (offset unpaid delivery receivable first before cash refund!)
    const isDeliveryOrig = origSale.invoiceType === SaleInvoiceTypeEnum.DELIVERY;
    const requestedCreditMinor = Math.max(
      0,
      Math.trunc(input.refundToCustomerCreditMinor ?? 0),
    );
    if (requestedCreditMinor > 0 && !origSale.customerId) {
      throw BadRequestException({
        message: "Cannot refund to customer credit when original invoice has no customer",
      });
    }
    if (requestedCreditMinor > totalRefundMinor) {
      throw BadRequestException({
        message: "Refund to customer credit cannot exceed total refund amount",
      });
    }

    const retSettlement = computeDeliveryReturnSettlement({
      isDelivery: isDeliveryOrig,
      totalReturnValueMinor: totalRefundMinor,
      currentUnpaidMinor: origSale.unpaidMinor ?? 0,
      paidMinor: origSale.paidMinor ?? 0,
      requestedCreditRefundMinor: requestedCreditMinor,
    });
    const creditRefundMinor = retSettlement.creditRefundMinor;
    const monetaryRefundDue = retSettlement.monetaryRefundDue;
    const effectiveTotalRefundMinor = isDeliveryOrig
      ? retSettlement.actualRefundMinor
      : totalRefundMinor;

    let refundPayments = [];
    if (
      monetaryRefundDue > 0 &&
      Array.isArray(input.refundPayments) &&
      input.refundPayments.length > 0
    ) {
      refundPayments = input.refundPayments.map((p) => ({
        paymentMethod: p.paymentMethod,
        amountMinor: Math.trunc(p.amountMinor),
      }));
      const sum = refundPayments.reduce((s, p) => s + p.amountMinor, 0);
      if (sum !== monetaryRefundDue) {
        throw BadRequestException({
          message: `Refund payment amounts (${sum}) must equal monetary refund due (${monetaryRefundDue})`,
        });
      }
    } else if (monetaryRefundDue > 0) {
      const defaultMethod =
        input.paymentMethod ||
        (origSale.payments?.[0]?.paymentMethod ?? PaymentMethodEnum.CASH);
      refundPayments = [
        { paymentMethod: defaultMethod, amountMinor: monetaryRefundDue },
      ];
    }

    // Check if refund method differs from original invoice payment method(s) (only when money leaves!)
    const origMethods = new Set(
      origSale.payments?.length
        ? origSale.payments.map((p) => p.paymentMethod)
        : [origSale.paymentMethod || PaymentMethodEnum.CASH],
    );
    const refundMethodOverridden =
      refundPayments.length > 0 &&
      refundPayments.some((p) => !origMethods.has(p.paymentMethod));
    if (refundMethodOverridden) {
      const canOverride =
        user.role === RoleEnum.OWNER || user.permissions?.canApproveReturns === true;
      if (!canOverride) {
        throw ForbiddenException({
          message:
            "Refunding via a different payment method than the original sale requires return approval permission",
        });
      }
      if (!input.refundOverrideReason || input.refundOverrideReason.trim().length < 3) {
        throw BadRequestException({
          message:
            "A reason is required when refunding via a different payment method than the original sale",
        });
      }
    }

    const summaryRefundMethod =
      refundPayments.length > 1
        ? SalePaymentSummaryEnum.MIXED
        : refundPayments.length === 1
          ? refundPayments[0].paymentMethod
          : creditRefundMinor > 0
            ? SalePaymentSummaryEnum.CREDIT
            : SalePaymentSummaryEnum.UNPAID;

    const cashRefundMinor = refundPayments
      .filter((p) => p.paymentMethod === PaymentMethodEnum.CASH)
      .reduce((s, p) => s + p.amountMinor, 0);

    const [ret] = await SalesReturnModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: origSale.branchId,
          shiftId: shift._id,
          salesInvoiceId: origSale._id,
          customerId: origSale.customerId ?? null,
          returnNumber,
          paymentMethod: summaryRefundMethod,
          refundPayments,
          customerCreditMinor: creditRefundMinor,
          refundMethodOverridden,
          refundOverrideReason: refundMethodOverridden
            ? input.refundOverrideReason?.trim()
            : null,
          approvedBy: refundMethodOverridden ? user._id : null,
          totalRefundMinor: effectiveTotalRefundMinor,
          restockedCogsMinor,
          lossCogsMinor,
          reason: input.reason,
          processedBy: user._id,
          idempotencyKey: input.idempotencyKey,
        },
      ],
      { session },
    );

    const createdRetItems = await SalesReturnItemModel.create(
      returnItemsPayload.map((it) => ({ ...it, salesReturnId: ret._id })),
      { session, ordered: true },
    );

    if (quarantinedInspections.length) {
      await ReturnInspectionModel.create(
        quarantinedInspections.map((q) => {
          const matchedItem = createdRetItems.find(
            (ci) =>
              String(ci.medicineId) === String(q.medicineId) &&
              ci.condition === ReturnConditionEnum.QUARANTINED,
          );
          return {
            ...q,
            salesReturnId: ret._id,
            salesReturnItemId: matchedItem?._id,
          };
        }),
        { session, ordered: true },
      );
    }

    if (movements.length) {
      await StockMovementModel.create(
        movements.map((m) => ({ ...m, referenceId: ret._id })),
        { session, ordered: true },
      );
    }

    // Record immutable SalePayment refund entries for Daily Closing aggregation
    if (refundPayments.length > 0) {
      await SalePaymentModel.create(
        refundPayments.map((p, pIdx) => ({
          ownerId: user.ownerId,
          branchId: origSale.branchId,
          shiftId: shift._id,
          salesInvoiceId: origSale._id,
          salesReturnId: ret._id,
          customerId: origSale.customerId ?? null,
          kind: "refund",
          direction: "out",
          paymentMethod: p.paymentMethod,
          amountMinor: p.amountMinor,
          recordedBy: user._id,
          recordedAt: new Date(),
          idempotencyKey: input.idempotencyKey
            ? `${input.idempotencyKey}:r${pIdx}`
            : null,
        })),
        { session, ordered: true },
      );
    }

    // STRICT CASH DRAWER ISOLATION: Only cash refunds decrease physical drawer cash
    if (cashRefundMinor > 0) {
      await CashTransactionModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: origSale.branchId,
            shiftId: shift._id,
            type: CashTransactionTypeEnum.REFUND,
            direction: CashDirectionEnum.OUT,
            paymentMethod: PaymentMethodEnum.CASH,
            amountMinor: cashRefundMinor,
            referenceType: "sales_return",
            referenceId: ret._id,
            description: `Refund ${returnNumber} for ${origSale.invoiceNumber} (Cash)`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    // Credit customer account balance if refunded to account
    if (creditRefundMinor > 0 && origSale.customerId) {
      const custDoc = await CustomerModel.findOne({
        _id: origSale.customerId,
        ownerId: user.ownerId,
      }).session(session);
      if (custDoc) {
        const prevBal = custDoc.balanceMinor ?? 0;
        const nextBal = prevBal + creditRefundMinor;
        custDoc.balanceMinor = nextBal;
        custDoc.lastTransactionAt = new Date();
        await custDoc.save({ session });
        await CustomerLedgerModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: origSale.branchId,
              customerId: custDoc._id,
              entryType: CustomerLedgerTypeEnum.SALES_RETURN_CREDIT,
              deltaMinor: creditRefundMinor,
              previousBalanceMinor: prevBal,
              newBalanceMinor: nextBal,
              salesInvoiceId: origSale._id,
              salesReturnId: ret._id,
              description: `Sales return ${returnNumber} credited to account`,
              performedBy: user._id,
            },
          ],
          { session },
        );
      }
    }

    await ShiftModel.updateOne(
      { _id: shift._id },
      { $inc: { cashRefundsTotalMinor: cashRefundMinor, returnsCount: 1 } },
      { session },
    );

    // Update original sale status (partially vs fully returned) + delivery receivable offset
    const allItems = await SalesInvoiceItemModel.find({
      salesInvoiceId: origSale._id,
    }).session(session);
    const allReturned = allItems.every((i) => i.returnedQuantity >= i.quantity);
    const invoiceUpdateSet = {
      status: allReturned
        ? SaleStatusEnum.FULLY_RETURNED
        : SaleStatusEnum.PARTIALLY_RETURNED,
    };
    if (isDeliveryOrig) {
      const nextUnpaid = retSettlement.nextUnpaidMinor;
      const nextCollectionStatus =
        nextUnpaid === 0
          ? DeliveryCollectionStatusEnum.FULLY_COLLECTED
          : (origSale.paidMinor ?? 0) > 0
            ? DeliveryCollectionStatusEnum.PARTIALLY_COLLECTED
            : DeliveryCollectionStatusEnum.PENDING_COLLECTION;
      invoiceUpdateSet.unpaidMinor = nextUnpaid;
      invoiceUpdateSet.collectionStatus = nextCollectionStatus;
      invoiceUpdateSet.paymentStatus =
        nextUnpaid === 0
          ? SalePaymentStatusEnum.PAID
          : (origSale.paidMinor ?? 0) > 0
            ? SalePaymentStatusEnum.PARTIAL
            : SalePaymentStatusEnum.UNPAID;
      if (
        origSale.deliveryStatus !== DeliveryStatusEnum.FAILED ||
        !allReturned
      ) {
        invoiceUpdateSet.deliveryStatus = allReturned
          ? DeliveryStatusEnum.RETURNED
          : DeliveryStatusEnum.PARTIALLY_RETURNED;
      }
      if (nextUnpaid === 0 && !origSale.deliverySettledAt) {
        invoiceUpdateSet.deliverySettledAt = new Date();
      }
      // If still has remaining unpaid balance on partial return, keep sale status pending_delivery
      if (!allReturned && nextUnpaid > 0) {
        invoiceUpdateSet.status = SaleStatusEnum.PENDING_DELIVERY;
      }
    }
    await SalesInvoiceModel.updateOne(
      { _id: origSale._id },
      {
        $set: invoiceUpdateSet,
        $inc: { returnedValueMinor: totalRefundMinor },
      },
      { session },
    );

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: origSale.branchId,
      action: ActivityActionEnum.RETURN_CREATED,
      entityType: "sales_return",
      entityId: ret._id,
      newValues: {
        returnNumber,
        salesInvoiceId: origSale._id,
        totalRefundMinor,
        paymentMethod: summaryRefundMethod,
        customerCreditMinor: creditRefundMinor,
        refundMethodOverridden,
      },
      reason: input.reason,
      ip,
      session,
    });

    return ret._id;
  });

  const saved = await SalesReturnModel.findById(createdReturnId)
    .populate("branchId", "name")
    .populate("salesInvoiceId", "invoiceNumber")
    .populate("processedBy", "fullName")
    .lean();
  const items = await SalesReturnItemModel.find({
    salesReturnId: createdReturnId,
  })
    .populate("medicineId", "brandName")
    .lean();

  // Recalculate predictive forecasts after finalized sales return (non-blocking)
  await scheduleForecastRecalculation({
    ownerId: user.ownerId,
    pairs: items.map((it) => ({
      branchId: saved.branchId?._id ?? saved.branchId,
      medicineId: it.medicineId?._id ?? it.medicineId,
    })),
  });

  return serializeReturn(saved, items, user.role);
};

export const listReturns = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["returnedAt", "totalRefundMinor"],
    defaultSort: "returnedAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;
  if (query.salesInvoiceId) filter.salesInvoiceId = query.salesInvoiceId;
  if (query.from || query.to) {
    filter.returnedAt = {};
    if (query.from) filter.returnedAt.$gte = combineDateTime(query.from);
    if (query.to) filter.returnedAt.$lte = combineDateTime(query.to, "23:59");
  }

  const [rows, total] = await Promise.all([
    SalesReturnModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("salesInvoiceId", "invoiceNumber")
      .populate("processedBy", "fullName")
      .lean(),
    SalesReturnModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map((r) => serializeReturn(r, [], user.role)),
    meta: buildMeta({ ...p, total }),
  };
};

export const listReturnInspections = async (query, user) => {
  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;
  filter.status = query.status || "pending";

  const rows = await ReturnInspectionModel.find(filter)
    .sort({ createdAt: -1 })
    .limit(100)
    .populate("branchId", "name")
    .populate("medicineId", "brandName brandNameAr barcode")
    .populate("salesReturnId", "returnNumber returnedAt")
    .populate("inspectedBy", "fullName")
    .lean();
  return rows;
};

/**
 * Resolves a quarantined customer return item atomically:
 * - `restocked_sellable`: returns quantity to original batch & refreshes stock summary
 * - `damaged` | `expired` | `opened`: writes off as non-sellable loss without inflating stock
 */
export const resolveReturnInspection = async (id, { outcome, notes }, user, ip) => {
  const existing = await ReturnInspectionModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  }).lean();
  if (!existing) throw NotFoundException({ message: "Return inspection record not found" });
  await assertBranchAccess(user, existing.branchId, { requireActive: true });

  const settings = await getTenantSettings(user.ownerId);

  const resolved = await runInTransaction(async (session) => {
    const claimed = await ReturnInspectionModel.findOneAndUpdate(
      { _id: id, ownerId: user.ownerId, status: "pending" },
      {
        $set: {
          status: outcome,
          inspectionNotes: notes,
          inspectedBy: user._id,
          inspectedAt: new Date(),
        },
      },
      { new: true, session },
    );
    if (!claimed) {
      throw BadRequestException({
        message: "This quarantined return item has already been inspected",
      });
    }

    const stock = await PharmacyStockModel.findOne({
      ownerId: user.ownerId,
      branchId: claimed.branchId,
      medicineId: claimed.medicineId,
    }).session(session);
    const before = stock?.availableQuantity ?? 0;
    const cogsPortion = claimed.quantity * claimed.unitCostMinor;

    if (outcome === "restocked_sellable") {
      if (claimed.targetBatchId) {
        await StockBatchModel.findOneAndUpdate(
          { _id: claimed.targetBatchId, ownerId: user.ownerId },
          {
            $inc: { remainingQuantity: claimed.quantity },
            $set: { status: BatchStatusEnum.ACTIVE },
          },
          { session },
        );
      }
      if (stock) {
        stock.weightedAvgCostMinor = computeWeightedAverageCost({
          existingQty: before,
          existingAvgCostMinor: stock.weightedAvgCostMinor,
          incomingQty: claimed.quantity,
          incomingTotalCostMinor: cogsPortion,
        });
        await stock.save({ session });
      }
      await refreshStockSummary({
        session,
        ownerId: user.ownerId,
        branchId: claimed.branchId,
        medicineId: claimed.medicineId,
        timezone: settings.timezone,
      });

      await StockMovementModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: claimed.branchId,
            medicineId: claimed.medicineId,
            batchId: claimed.targetBatchId,
            type: StockMovementTypeEnum.RETURN_IN,
            quantityDelta: claimed.quantity,
            unitCostMinor: claimed.unitCostMinor,
            totalCostMinor: cogsPortion,
            balanceBefore: before,
            balanceAfter: before + claimed.quantity,
            referenceType: "return_inspection",
            referenceId: claimed._id,
            reason: `Quarantine inspection passed (sellable)${notes ? `: ${notes}` : ""}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    } else {
      await StockMovementModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: claimed.branchId,
            medicineId: claimed.medicineId,
            type: StockMovementTypeEnum.RETURN_DAMAGED_LOSS,
            quantityDelta: 0,
            unitCostMinor: claimed.unitCostMinor,
            totalCostMinor: -cogsPortion,
            balanceBefore: before,
            balanceAfter: before,
            referenceType: "return_inspection",
            referenceId: claimed._id,
            reason: `Quarantine inspection rejected (${outcome})${notes ? `: ${notes}` : ""}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: claimed.branchId,
      action: ActivityActionEnum.RETURN_INSPECTED,
      entityType: "return_inspection",
      entityId: claimed._id,
      oldValues: { status: "pending" },
      newValues: { status: outcome, quantity: claimed.quantity },
      reason: notes,
      ip,
      session,
    });

    return claimed.toObject();
  });

  return resolved;
};
