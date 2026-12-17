export interface DbUser {
  id: number;
  uid: string;
  email: string;
  fullName: string | null;
  isPlatformAdmin: boolean;
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  industryKey?: string | null;
  deploymentMode: string;
  licenseTier: string;
  status: string;
  currency: string;
  timezone: string;
  taxRate: string;
  taxMode: 'inclusive' | 'exclusive';
  allowNegativeStock: boolean;
  enableShifts: boolean;
  receiptHeader: string;
  receiptFooter: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  taxPin: string | null;
}

export interface Branch {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  address: string | null;
  phone: string | null;
  isActive: boolean;
}

export interface TenantMembership {
  id: string;
  tenantId: string;
  role: string;
  displayName: string;
  defaultBranchId: string | null;
  permissions: string[];
  status: string;
  tenantName: string;
  tenantSlug: string;
  currency: string;
  deploymentMode: string;
  licenseTier: string;
  industryKey?: string | null;
  effectiveRole?: string;
  effectivePermissions?: string[];
}

export interface UnitOfMeasure {
  id: string;
  code: string;
  name: string;
  precision: number;
}

export interface Category {
  id: string;
  name: string;
  description: string | null;
}

export interface ProductUnit {
  id: string;
  productId: string;
  unitId: string;
  baseFactor: string;
  sellingPrice: string;
  barcode: string | null;
  isDefaultSaleUnit: boolean;
  isDefaultPurchaseUnit: boolean;
  unit: UnitOfMeasure | null;
}

export interface InventoryBalanceRow {
  id: string;
  branchId: string;
  productId: string;
  quantity: string;
  damagedQuantity: string;
  inTransitQuantity: string;
  updatedAt: string;
  sku?: string;
  productName?: string;
  purchaseCost?: string;
  sellingPrice?: string;
  reorderThreshold?: string;
  isArchived?: boolean;
  branchName?: string;
  branchCode?: string;
  unitCode?: string;
  unitName?: string;
  ledgerSum?: string;
  reconciled?: boolean;
}

export interface Product {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  description: string | null;
  categoryId: string | null;
  baseUnitId: string;
  purchaseCost: string;
  sellingPrice: string;
  taxable: boolean;
  allowDecimalQuantity: boolean;
  reorderThreshold: string;
  imageUrl: string | null;
  isArchived: boolean;
  category: Category | null;
  baseUnit: UnitOfMeasure | null;
  units: ProductUnit[];
  balances: InventoryBalanceRow[];
}

export interface CashierShift {
  id: string;
  branchId: string;
  cashierUserId?: number;
  branchName?: string;
  branchCode?: string;
  cashierEmail?: string;
  cashierName?: string;
  status: 'open' | 'closed';
  openingFloat: string;
  cashSalesTotal: string;
  cashRefundsTotal: string;
  paidOutsTotal: string;
  expectedCash: string;
  countedCash: string | null;
  variance: string | null;
  varianceNotes: string | null;
  cashSubmitted?: string | null;
  closingDrawerBalance?: string | null;
  submittedTo?: string | null;
  mpesaSalesTotal?: string;
  cardSalesTotal?: string;
  bankTransferSalesTotal?: string;
  creditSalesTotal?: string;
  otherPaymentsTotal?: string;
  totalSalesAmount?: string;
  openedAt: string;
  closedAt: string | null;
}

export interface NextShiftFloatInfo {
  branchId: string;
  hasPreviousShift: boolean;
  openingFloat: string;
  lastClosedAt: string | null;
  lastCountedCash: string | null;
  lastCashSubmitted: string | null;
  lastSubmittedTo: string | null;
  lastShiftId: string | null;
}

export interface SaleItem {
  id: string;
  productId: string;
  unitId: string;
  productName: string;
  unitName: string;
  quantity: string;
  baseQuantity: string;
  unitPrice: string;
  costSnapshot: string;
  discount: string;
  taxAmount: string;
  lineTotal: string;
  returnedQty: string;
  allowDecimalQuantity?: boolean;
}

export interface PaymentRecord {
  id: string;
  saleId: string | null;
  customerId: string | null;
  method: string;
  amount: string;
  status: string;
  paymentType: string;
  providerReference: string | null;
  createdAt: string;
}

export interface Sale {
  id: string;
  branchId: string;
  customerId: string | null;
  cashierUserId?: number | null;
  receiptNumber: string;
  status: string;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  grandTotal: string;
  paidTotal: string;
  balanceDue: string;
  changeGiven: string;
  reprintCount: number;
  notes: string | null;
  createdAt: string;
  addedByName?: string | null;
  addedByEmail?: string | null;
  returnDue?: string;
  branch: Branch | null;
  customer: Customer | null;
  items: SaleItem[];
  payments: PaymentRecord[];
}

export interface Customer {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  creditLimit: string;
  allowCredit: boolean;
  salesCount?: number;
  totalSpend?: string;
  outstandingBalance?: string;
}

export interface Supplier {
  id: string;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  taxPin: string | null;
  paymentTerms: string | null;
  address: string | null;
  notes: string | null;
  totalOrdered?: string;
  totalReceivedValue?: string;
  totalPaid?: string;
  outstandingBalance?: string;
}

export interface PurchaseOrder {
  id: string;
  branchId: string;
  supplierId: string;
  poNumber: string;
  status: string;
  totalAmount: string;
  receivedAmount: string;
  paidAmount: string;
  invoiceNumber: string | null;
  notes: string | null;
  createdAt: string;
  supplier: Supplier | null;
  branch: Branch | null;
  items: Array<{
    id: string;
    productId: string;
    unitId: string;
    orderedQty: string;
    receivedQty: string;
    unitCost: string;
    lineTotal: string;
    product: Product | null;
    unit: UnitOfMeasure | null;
  }>;
  receipts: Array<{
    id: string;
    receiptNo: string;
    createdAt: string;
    notes: string | null;
  }>;
}

export interface Expense {
  id: string;
  branchId: string;
  branchName?: string;
  branchCode?: string;
  category: string;
  payee: string;
  amount: string;
  paymentMethod: string;
  expenseDate: string;
  description: string | null;
  attachmentRef: string | null;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  branchId: string | null;
  actorEmail: string | null;
  action: string;
  entityType: string;
  entityId: string;
  correlationId: string | null;
  summary: Record<string, unknown> | null;
  createdAt: string;
}

export interface ImportedProductCandidate {
  rowId: string;
  selected: boolean;
  sku: string;
  barcode: string;
  name: string;
  description: string;
  category: string;
  baseUnitCode: string;
  baseUnitName: string;
  purchaseCost: string;
  sellingPrice: string;
  reorderThreshold: string;
  openingStock: string;
  taxable: boolean;
  allowDecimalQuantity?: boolean;
  altUnitCode: string;
  altUnitFactor: string;
  altUnitPrice: string;
  skuAutoGenerated: boolean;
  existsInCatalogue: boolean;
  existingProductId: string | null;
  warnings: string[];
}

export interface ImportParseResponse {
  fileName: string;
  fileType: 'pdf' | 'excel' | 'csv';
  parserUsed: 'spreadsheet' | 'gemini_pdf' | 'gemini_spreadsheet';
  totalExtracted: number;
  existingMatches: number;
  items: ImportedProductCandidate[];
}

export interface ProductHistoryMovementItem {
  id: string;
  kind: 'movement';
  createdAt: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  movementType: string;
  typeLabel: string;
  sourceType: string | null;
  sourceId: string | null;
  referenceNo: string | null;
  counterparty: string | null;
  quantityDelta: string;
  balanceAfter: string;
  reason: string | null;
  actorEmail: string | null;
}

export interface ProductHistoryAuditItem {
  id: string;
  kind: 'audit';
  createdAt: string;
  branchId: string | null;
  branchName: string | null;
  branchCode: string | null;
  action: string;
  actorEmail: string | null;
  summary: Record<string, unknown> | null;
}

export interface ProductHistorySaleItem {
  id: string;
  saleId: string;
  receiptNumber: string;
  saleStatus: string;
  createdAt: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  customerName: string | null;
  unitCode: string;
  quantity: string;
  baseQuantity: string;
  unitPrice: string;
  costSnapshot: string;
  discount: string;
  lineTotal: string;
  returnedQty: string;
}

export interface ProductHistoryPurchaseItem {
  id: string;
  purchaseOrderId: string;
  poNumber: string;
  poStatus: string;
  createdAt: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  supplierName: string;
  unitCode: string;
  orderedQty: string;
  receivedQty: string;
  unitCost: string;
  lineTotal: string;
}

export interface ProductHistoryTransferItem {
  id: string;
  transferNo: string;
  status: string;
  quantity: string;
  notes: string | null;
  dispatchedAt: string;
  receivedAt: string | null;
  fromBranchCode: string;
  fromBranchName: string;
  toBranchCode: string;
  toBranchName: string;
}

export interface ProductHistoryResponse {
  product: {
    id: string;
    sku: string;
    barcode: string | null;
    name: string;
    description: string | null;
    categoryName: string | null;
    baseUnitCode: string;
    baseUnitName: string;
    purchaseCost: string;
    sellingPrice: string;
    reorderThreshold: string;
    taxable: boolean;
    allowDecimalQuantity: boolean;
    isArchived: boolean;
    createdAt: string;
  };
  balances: Array<{
    branchId: string;
    branchCode: string;
    branchName: string;
    quantity: string;
    damagedQuantity: string;
    inTransitQuantity: string;
    updatedAt: string;
  }>;
  summary: {
    totalOnHand: string;
    totalDamaged: string;
    totalInTransit: string;
    totalSoldBaseQty: string;
    totalReturnedBaseQty: string;
    totalPurchasedBaseQty: string;
    totalAdjustedBaseQty: string;
    totalSalesRevenue: string;
    totalCostOfGoodsSold: string;
    grossProfit: string;
    lastSoldAt: string | null;
    lastRestockedAt: string | null;
  };
  stockSummary: {
    totalPurchase: string;
    openingStock: string;
    totalSellReturn: string;
    stockTransfersIn: string;
    totalSold: string;
    totalStockAdjustment: string;
    totalDamagedOrQuarantined: string;
    stockTransfersOut: string;
    currentStock: string;
  };
  movements: ProductHistoryMovementItem[];
  salesHistory: ProductHistorySaleItem[];
  purchasesHistory: ProductHistoryPurchaseItem[];
  transfersHistory: ProductHistoryTransferItem[];
  auditHistory: ProductHistoryAuditItem[];
}

export type QuotationStatus = 'draft' | 'active' | 'converted' | 'cancelled';

export interface QuotationItem {
  id: string;
  quotationId: string;
  productId: string;
  unitId: string;
  productName: string;
  sku: string;
  unitName: string;
  unitCode: string;
  quantity: string;
  unitPrice: string;
  discount: string;
  taxAmount: string;
  lineTotal: string;
}

export interface Quotation {
  id: string;
  branchId: string;
  customerId: string | null;
  createdByUserId: number | null;
  quoteNumber: string;
  status: QuotationStatus;
  validUntil: string | null;
  subtotal: string;
  discountTotal: string;
  invoiceDiscount: string;
  taxTotal: string;
  grandTotal: string;
  notes: string | null;
  convertedSaleId: string | null;
  convertedAt: string | null;
  createdAt: string;
  updatedAt: string;
  branch: Branch | null;
  customer: Customer | null;
  convertedSaleReceiptNumber: string | null;
  createdByName: string | null;
  items: QuotationItem[];
}



