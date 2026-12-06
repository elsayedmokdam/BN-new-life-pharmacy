/**
 * Versioned bilingual Help Center catalog (v1.0).
 * Served through help.service.js abstraction so future MongoDB-backed
 * editorial articles can replace this source with zero frontend changes.
 */
export const HELP_CATALOG_VERSION = "1.0.0";

export const HELP_ARTICLES = [
  {
    id: "getting-started-profile",
    category: "getting_started",
    title: "Setting Up Your Pharmacy Profile & Branches",
    titleAr: "إعداد ملف الصيدلية والفروع",
    summary:
      "Configure your pharmacy name, logo, receipt header/footer, timezone, and branch details before starting daily sales.",
    summaryAr:
      "اضبط اسم الصيدلية والشعار وترويسة الفاتورة والمنطقة الزمنية وبيانات الفروع قبل بدء المبيعات اليومية.",
    steps: [
      "Open Settings → Pharmacy Profile to upload your logo and enter your commercial details.",
      "Open Branches to verify or add your pharmacy branch address and phone number.",
      "Review Receipt Header & Footer so printed POS receipts reflect your pharmacy branding.",
    ],
    stepsAr: [
      "افتح الإعدادات ← ملف الصيدلية لرفع الشعار وإدخال البيانات التجارية.",
      "افتح الفروع للتحقق من عنوان الفرع ورقم الهاتف أو إضافة فروع جديدة.",
      "راجع ترويسة وتذييل الإيصال لضمان ظهور هوية صيدليتك على فواتير البيع.",
    ],
    actionUrl: "/owner/settings",
    tags: ["setup", "branding", "logo", "branch", "إعداد", "شعار", "فرع"],
  },
  {
    id: "staff-permissions-shifts",
    category: "staff_shifts",
    title: "Managing Employees, Permissions & Blind Shift Handovers",
    titleAr: "إدارة الموظفين والصلاحيات وتسليم الورديات",
    summary:
      "Assign granular branch permissions per employee and run transparent shift openings and blind cash handovers.",
    summaryAr:
      "حدد صلاحيات كل موظف بدقة لكل فرع وأدر فتح الورديات وتسليم النقدية بشفافية تامة.",
    steps: [
      "Go to Staff → Add Employee and assign them to one or more branches.",
      "Toggle individual permissions (POS, Purchases, Returns, Inventory, AI Prescription Scanner) independently of your subscription plan.",
      "Each cashier opens a shift before selling and counts cash at handover; discrepancies notify the Owner automatically.",
    ],
    stepsAr: [
      "اذهب إلى الموظفين ← إضافة موظف وربطه بفرع واحد أو أكثر.",
      "فعّل الصلاحيات الفردية (نقطة البيع، المشتريات، المرتجعات، المخزون، ماسح الروشتات) بشكل مستقل عن الباقة.",
      "يفتح كل موظف وردية قبل البيع ويُجري جرداً نقدياً عند التسليم؛ وأي عجز أو زيادة يُرسل إشعاراً فورياً للمالك.",
    ],
    actionUrl: "/owner/staff",
    tags: ["staff", "permissions", "shift", "handover", "موظفين", "صلاحيات", "وردية"],
  },
  {
    id: "purchases-barcode-pricing",
    category: "inventory_purchases",
    title: "Recording Purchase Invoices & Barcode Scanner Pricing",
    titleAr: "تسجيل فواتير المشتريات وتسعير ماسح الباركود",
    summary:
      "Scan GS1/EAN barcodes to add medicines quickly, switch between Percentage (%) and Fixed Amount (EGP) discounts, and approve stock into FEFO batches.",
    summaryAr:
      "امسح باركود الأدوية لإضافتها بسرعة، واختر الخصم بالنسبة المئوية أو المبلغ الثابت، ثم اعتمد الفاتورة لإضافة الدفعات بنظام FEFO.",
    steps: [
      "Open Purchases → New Purchase Invoice and select the Supplier and Branch.",
      "Scan a medicine barcode or search by name, enter Selling Price and Discount (% or EGP), or enter Purchase Price directly.",
      "Enter batch number and expiry date, then approve the invoice to update stock batches and supplier ledger atomically.",
    ],
    stepsAr: [
      "افتح المشتريات ← فاتورة شراء جديدة واختر المورد والفرع.",
      "امسح الباركود أو ابحث بالاسم، وأدخل سعر البيع والخصم (نسبة % أو مبلغ بالجنيه)، أو أدخل سعر الشراء مباشرة.",
      "أدخل رقم التشغيلة وتاريخ الصلاحية ثم اعتمد الفاتورة لتحديث المخزون وحساب المورد تلقائياً.",
    ],
    actionUrl: "/owner/purchases",
    tags: ["purchase", "barcode", "discount", "fefo", "مشتريات", "باركود", "خصم"],
  },
  {
    id: "pos-sales-returns",
    category: "pos_sales",
    title: "Fast POS Checkout, Strips, Manual Payments & Sales Returns",
    titleAr: "نقطة البيع السريعة وبيع الشرائط والمدفوعات والمرتجعات",
    summary:
      "Sell whole packs or strips with automatic FEFO deduction, record cash/wallet/Visa/bank transfers, and handle inspected returns.",
    summaryAr:
      "بع بالعلبة أو الشريط مع خصم تلقائي حسب الأقرب انتهاءً (FEFO)، وسجل الدفع النقدي أو المحفظة أو الفيزا أو التحويل البنكي وأدر المرتجعات.",
    steps: [
      "Ensure a shift is open, then scan barcodes or search medicines in POS.",
      "Select Pack or Strip unit (where supported) and choose manual payment methods (Cash, Wallet, Bank Transfer, Visa, or Mixed).",
      "To process a return, open Sales → select the invoice → create a Return and inspect item condition before restocking.",
    ],
    stepsAr: [
      "تأكد من فتح وردية، ثم امسح الباركود أو ابحث عن الدواء في نقطة البيع.",
      "اختر وحدة البيع (علبة أو شريط) وحدد وسيلة الدفع المسجلة يدوياً (نقدي، محفظة، تحويل بنكي، فيزا، أو مختلط).",
      "للمرتجعات، افتح المبيعات ← اختر الفاتورة ← أنشئ مرتجعاً وافحص حالة الصنف قبل إعادته للمخزون.",
    ],
    actionUrl: "/owner/pos",
    tags: ["pos", "sale", "strip", "return", "cash", "نقطة البيع", "شريط", "مرتجع"],
  },
  {
    id: "smart-inventory-forecasting",
    category: "inventory_purchases",
    title: "Understanding Smart Inventory Forecasting & Stock Alerts",
    titleAr: "فهم التنبؤ الذكي بالمخزون وتنبيهات النفاد",
    summary:
      "Predictive alerts analyze your weighted 90-day sales velocity to estimate days of stock remaining and suggested reorder quantities.",
    summaryAr:
      "تحلل التنبيهات الذكية معدل المبيعات المرجّح خلال 90 يوماً لحساب أيام التغطية المتبقية وكميات إعادة الطلب المقترحة.",
    steps: [
      "Open Inventory → Predictive Alerts to review Out of Stock, Critical (≤6d), Warning (≤14d), and Approaching Low (≤30d) items.",
      "Adjust coverage windows and safety stock days anytime under Settings → Inventory.",
      "Medicines without enough sales history are labeled Insufficient Data, while zero sellable stock always triggers Out of Stock.",
    ],
    stepsAr: [
      "افتح المخزون ← التنبيهات التنبؤية لمراجعة الأصناف النافدة والحرجة (≤6 أيام) والتحذيرية (≤14 يوماً) والقريبة من الانخفاض (≤30 يوماً).",
      "عدّل فترات التغطية وأيام مخزون الأمان في أي وقت من الإعدادات ← المخزون.",
      "الأدوية الحديثة بدون تاريخ مبيعات كافٍ تُصنف كبيانات غير كافية، بينما الرصيد الصفري يطلق دائماً تنبيه نفاد.",
    ],
    actionUrl: "/owner/inventory",
    tags: ["forecast", "low stock", "reorder", "alerts", "تنبؤ", "نواقص", "إعادة طلب"],
  },
  {
    id: "ai-prescription-profitability",
    category: "ai_analytics",
    title: "AI Prescription Scanner & Medicine Profitability Ranking",
    titleAr: "ماسح الروشتات بالذكاء الاصطناعي وترتيب ربحية الأدوية",
    summary:
      "Upload prescriptions in POS for automatic draft cart matching and review Diamond/Gold/Silver/Bronze profitability insights on your Owner Dashboard.",
    summaryAr:
      "ارفع صورة الروشتة في نقطة البيع لتجهيز السلة تلقائياً، وتابع ترتيب ربحية الأدوية (ماسي/ذهبي/فضي/برونزي) من لوحة المالك.",
    steps: [
      "Verify your subscription plan includes AI Prescription Scanner and Profitability Analytics under My Subscription.",
      "In POS, click Scan Prescription to upload a photo, review matched medicines & dosages, and confirm before adding to cart.",
      "Grant staff access individually via Staff Permissions → Can Use AI Prescription Scanner.",
    ],
    stepsAr: [
      "تأكد من تضمين ميزتي ماسح الروشتات وتحليلات الربحية في باقتك من صفحة اشتراكي.",
      "في نقطة البيع، اضغط على مسح روشتة لرفع الصورة ومراجعة الأدوية المقترحة وتأكيدها قبل الإضافة للسلة.",
      "يمكنك منح الموظفين الصلاحية بشكل فردي من صلاحيات الموظفين ← استخدام ماسح الروشتات.",
    ],
    actionUrl: "/owner/subscription",
    tags: ["ai", "prescription", "roshita", "profitability", "روشتة", "ذكاء اصطناعي", "ربحية"],
  },
  {
    id: "subscriptions-upgrades-cash",
    category: "billing_subscription",
    title: "Subscriptions, Renewals & Requesting a Plan Upgrade",
    titleAr: "الاشتراكات والتجديد وطلب ترقية الباقة",
    summary:
      "Compare plans, submit an Ask to Upgrade request, and coordinate manual cash renewal with Platform Administration.",
    summaryAr:
      "قارن الباقات المتاحة، وقدّم طلب ترقية (اطلب الترقية)، وتواصل مع إدارة المنصة لإتمام التفعيل والتجديد النقدي.",
    steps: [
      "Open My Subscription to view your current plan, expiry countdown, usage quotas, and available plans.",
      "Click Ask to Upgrade on your desired plan and provide your preferred contact method (WhatsApp, Phone, or Email).",
      "Platform Administration will contact you directly to complete the upgrade and issue a cash receipt.",
    ],
    stepsAr: [
      "افتح صفحة اشتراكي لعرض الباقة الحالية والمدة المتبقية وحدود الاستخدام والباقات المتاحة.",
      "اضغط على اطلب الترقية على الباقة المناسبة وحدد وسيلة التواصل المفضلة (واتساب، هاتف، أو بريد إلكتروني).",
      "ستتواصل معك إدارة المنصة مباشرة لإتمام الترقية وإصدار إيصال الدفع النقدي.",
    ],
    actionUrl: "/owner/subscription",
    tags: ["subscription", "upgrade", "renew", "cash", "اشتراك", "ترقية", "تجديد"],
  },
];
