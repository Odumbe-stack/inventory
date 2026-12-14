import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// 1. Platform Users (linked to Auth UID)
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  fullName: text('full_name'),
  isPlatformAdmin: boolean('is_platform_admin').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 2. Tenants (Independent Hardware Businesses)
export const tenants = pgTable('tenants', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  deploymentMode: text('deployment_mode').notNull().default('centralized'), // centralized | dedicated
  licenseTier: text('license_tier').notNull().default('standard'), // starter | standard | enterprise
  status: text('status').notNull().default('active'), // active | suspended
  currency: text('currency').notNull().default('KES'),
  timezone: text('timezone').notNull().default('Africa/Nairobi'),
  taxRate: numeric('tax_rate', { precision: 5, scale: 2 }).notNull().default('16.00'),
  taxMode: text('tax_mode').notNull().default('inclusive'), // inclusive | exclusive
  allowNegativeStock: boolean('allow_negative_stock').notNull().default(false),
  enableShifts: boolean('enable_shifts').notNull().default(true),
  receiptHeader: text('receipt_header').notNull().default('Thank you for building with us'),
  receiptFooter: text('receipt_footer').notNull().default('Goods once sold are subject to store return policy.'),
  phone: text('phone'),
  email: text('email'),
  address: text('address'),
  taxPin: text('tax_pin'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 3. Branches (Business Locations)
export const branches = pgTable(
  'branches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    address: text('address'),
    phone: text('phone'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('branches_tenant_code_idx').on(table.tenantId, table.code),
    index('branches_tenant_idx').on(table.tenantId),
  ]
);

// 4. Tenant Users (Business Membership & RBAC Roles)
export const tenantUsers = pgTable(
  'tenant_users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    role: text('role').notNull().default('cashier'), // owner | manager | cashier | storekeeper | procurement | accountant
    defaultBranchId: uuid('default_branch_id').references(() => branches.id, { onDelete: 'set null' }),
    permissions: jsonb('permissions').$type<string[]>().notNull().default([]),
    permissionsInitialized: boolean('permissions_initialized').notNull().default(false),
    branchAssignmentsInitialized: boolean('branch_assignments_initialized').notNull().default(false),
    status: text('status').notNull().default('active'), // active | inactive
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tenant_users_tenant_email_idx').on(table.tenantId, table.email),
    index('tenant_users_user_idx').on(table.userId),
  ]
);

// Staff may be assigned to more than one branch within the same tenant.
export const tenantUserBranches = pgTable(
  'tenant_user_branches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'restrict' }),
    tenantUserId: uuid('tenant_user_id').notNull().references(() => tenantUsers.id, { onDelete: 'cascade' }),
    branchId: uuid('branch_id').notNull().references(() => branches.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tenant_user_branches_membership_branch_idx').on(table.tenantUserId, table.branchId),
    index('tenant_user_branches_tenant_membership_idx').on(table.tenantId, table.tenantUserId),
    index('tenant_user_branches_tenant_branch_idx').on(table.tenantId, table.branchId),
  ]
);

// 5. Categories
export const categories = pgTable(
  'categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    description: text('description'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('categories_tenant_name_idx').on(table.tenantId, table.name),
  ]
);

// 6. Units of Measure
export const unitsOfMeasure = pgTable(
  'units_of_measure',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    precision: integer('precision').notNull().default(2),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uom_tenant_code_idx').on(table.tenantId, table.code),
  ]
);

// 7. Products (Product Master)
export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    sku: text('sku').notNull(),
    barcode: text('barcode'),
    name: text('name').notNull(),
    description: text('description'),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
    baseUnitId: uuid('base_unit_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    purchaseCost: numeric('purchase_cost', { precision: 18, scale: 2 }).notNull().default('0.00'),
    sellingPrice: numeric('selling_price', { precision: 18, scale: 2 }).notNull().default('0.00'),
    taxable: boolean('taxable').notNull().default(true),
    allowDecimalQuantity: boolean('allow_decimal_quantity').notNull().default(true),
    reorderThreshold: numeric('reorder_threshold', { precision: 18, scale: 3 }).notNull().default('10.000'),
    imageUrl: text('image_url'),
    isArchived: boolean('is_archived').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('products_tenant_sku_idx').on(table.tenantId, table.sku),
    index('products_tenant_barcode_idx').on(table.tenantId, table.barcode),
    index('products_tenant_name_idx').on(table.tenantId, table.name),
  ]
);

// 7b. Product Reference Images (Persistent Binary Storage)
export const productImages = pgTable(
  'product_images',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    mimeType: text('mime_type').notNull(),
    imageData: text('image_data').notNull(),
    fileSize: integer('file_size').notNull(),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('product_images_tenant_idx').on(table.tenantId)]
);

// 8. Product Unit Conversions & Unit-Specific Selling Prices
export const productUnits = pgTable(
  'product_units',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    unitId: uuid('unit_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    baseFactor: numeric('base_factor', { precision: 18, scale: 3 }).notNull(),
    sellingPrice: numeric('selling_price', { precision: 18, scale: 2 }).notNull(),
    barcode: text('barcode'),
    isDefaultSaleUnit: boolean('is_default_sale_unit').notNull().default(false),
    isDefaultPurchaseUnit: boolean('is_default_purchase_unit').notNull().default(false),
  },
  (table) => [
    uniqueIndex('product_units_product_unit_idx').on(table.productId, table.unitId),
    index('product_units_tenant_idx').on(table.tenantId),
  ]
);

// 9. Inventory Balances (Cached Balance per Product & Branch)
export const inventoryBalances = pgTable(
  'inventory_balances',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull().default('0.000'),
    damagedQuantity: numeric('damaged_quantity', { precision: 18, scale: 3 }).notNull().default('0.000'),
    inTransitQuantity: numeric('in_transit_quantity', { precision: 18, scale: 3 }).notNull().default('0.000'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('inv_balance_tenant_branch_prod_idx').on(table.tenantId, table.branchId, table.productId),
  ]
);

// 10. Stock Movements (Immutable Authoritative Stock Ledger)
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    quantityDelta: numeric('quantity_delta', { precision: 18, scale: 3 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 18, scale: 3 }).notNull(),
    movementType: text('movement_type').notNull(), // opening | purchase_receipt | sale | return_sellable | return_damaged | adjustment | damage | transfer_out | transfer_in | stock_count
    sourceType: text('source_type'),
    sourceId: text('source_id'),
    reason: text('reason'),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('stock_movements_tenant_created_idx').on(table.tenantId, table.createdAt),
    index('stock_movements_prod_idx').on(table.tenantId, table.productId),
  ]
);

// 11. Stock Transfers (Two-Step Dispatch & Receipt)
export const stockTransfers = pgTable(
  'stock_transfers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    transferNo: text('transfer_no').notNull(),
    fromBranchId: uuid('from_branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    toBranchId: uuid('to_branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
    status: text('status').notNull().default('in_transit'), // in_transit | received | cancelled
    notes: text('notes'),
    dispatchedBy: integer('dispatched_by').references(() => users.id, { onDelete: 'set null' }),
    receivedBy: integer('received_by').references(() => users.id, { onDelete: 'set null' }),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }).notNull().defaultNow(),
    receivedAt: timestamp('received_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('transfers_tenant_no_idx').on(table.tenantId, table.transferNo),
  ]
);

// 12. Suppliers
export const suppliers = pgTable(
  'suppliers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    contactPerson: text('contact_person'),
    phone: text('phone'),
    email: text('email'),
    taxPin: text('tax_pin'),
    paymentTerms: text('payment_terms').default('Net 30'),
    address: text('address'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('suppliers_tenant_idx').on(table.tenantId),
  ]
);

// 13. Customers
export const customers = pgTable(
  'customers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    phone: text('phone'),
    email: text('email'),
    address: text('address'),
    creditLimit: numeric('credit_limit', { precision: 18, scale: 2 }).notNull().default('0.00'),
    allowCredit: boolean('allow_credit').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('customers_tenant_idx').on(table.tenantId),
  ]
);

// 14. Purchase Orders
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'restrict' }),
    poNumber: text('po_number').notNull(),
    status: text('status').notNull().default('open'), // open | partial | received | cancelled
    totalAmount: numeric('total_amount', { precision: 18, scale: 2 }).notNull().default('0.00'),
    receivedAmount: numeric('received_amount', { precision: 18, scale: 2 }).notNull().default('0.00'),
    paidAmount: numeric('paid_amount', { precision: 18, scale: 2 }).notNull().default('0.00'),
    invoiceNumber: text('invoice_number'),
    notes: text('notes'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('po_tenant_number_idx').on(table.tenantId, table.poNumber),
  ]
);

// 15. Purchase Order Items
export const purchaseOrderItems = pgTable(
  'purchase_order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    purchaseOrderId: uuid('purchase_order_id')
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    unitId: uuid('unit_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    orderedQty: numeric('ordered_qty', { precision: 18, scale: 3 }).notNull(),
    receivedQty: numeric('received_qty', { precision: 18, scale: 3 }).notNull().default('0.000'),
    unitCost: numeric('unit_cost', { precision: 18, scale: 2 }).notNull(),
    lineTotal: numeric('line_total', { precision: 18, scale: 2 }).notNull(),
  },
  (table) => [
    index('po_items_po_idx').on(table.purchaseOrderId),
  ]
);

// 16. Goods Receipts
export const goodsReceipts = pgTable(
  'goods_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    purchaseOrderId: uuid('purchase_order_id')
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: 'restrict' }),
    receiptNo: text('receipt_no').notNull(),
    notes: text('notes'),
    receivedBy: integer('received_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('gr_tenant_no_idx').on(table.tenantId, table.receiptNo),
  ]
);

// 17. Goods Receipt Items
export const goodsReceiptItems = pgTable(
  'goods_receipt_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    goodsReceiptId: uuid('goods_receipt_id')
      .notNull()
      .references(() => goodsReceipts.id, { onDelete: 'cascade' }),
    poItemId: uuid('po_item_id')
      .notNull()
      .references(() => purchaseOrderItems.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    unitId: uuid('unit_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    acceptedQty: numeric('accepted_qty', { precision: 18, scale: 3 }).notNull(),
    rejectedQty: numeric('rejected_qty', { precision: 18, scale: 3 }).notNull().default('0.000'),
    baseQtyAdded: numeric('base_qty_added', { precision: 18, scale: 3 }).notNull(),
  }
);

// 18. Supplier Payments
export const supplierPayments = pgTable(
  'supplier_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'restrict' }),
    purchaseOrderId: uuid('purchase_order_id').references(() => purchaseOrders.id, { onDelete: 'set null' }),
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    method: text('method').notNull(),
    reference: text('reference'),
    notes: text('notes'),
    paidBy: integer('paid_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('supplier_payments_tenant_idx').on(table.tenantId, table.supplierId),
    uniqueIndex('supplier_payments_mpesa_reference_unique_idx')
      .on(table.tenantId, sql`lower(btrim(${table.reference}))`)
      .where(sql`${table.method} = 'mpesa' AND ${table.reference} IS NOT NULL AND btrim(${table.reference}) <> ''`),
  ]
);

// 19. Cashier Shifts & Cash Control
export const cashierShifts = pgTable(
  'cashier_shifts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    cashierUserId: integer('cashier_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('open'), // open | closed
    openingFloat: numeric('opening_float', { precision: 18, scale: 2 }).notNull().default('0.00'),
    cashSalesTotal: numeric('cash_sales_total', { precision: 18, scale: 2 }).notNull().default('0.00'),
    cashRefundsTotal: numeric('cash_refunds_total', { precision: 18, scale: 2 }).notNull().default('0.00'),
    paidOutsTotal: numeric('paid_outs_total', { precision: 18, scale: 2 }).notNull().default('0.00'),
    expectedCash: numeric('expected_cash', { precision: 18, scale: 2 }).notNull().default('0.00'),
    countedCash: numeric('counted_cash', { precision: 18, scale: 2 }),
    variance: numeric('variance', { precision: 18, scale: 2 }),
    varianceNotes: text('variance_notes'),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (table) => [
    index('shifts_tenant_status_idx').on(table.tenantId, table.status),
  ]
);

// 20. Sales
export const sales = pgTable(
  'sales',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    shiftId: uuid('shift_id').references(() => cashierShifts.id, { onDelete: 'set null' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    cashierUserId: integer('cashier_user_id').references(() => users.id, { onDelete: 'set null' }),
    receiptNumber: text('receipt_number').notNull(),
    idempotencyKey: text('idempotency_key'),
    status: text('status').notNull().default('completed'), // completed | partially_returned | returned | voided
    subtotal: numeric('subtotal', { precision: 18, scale: 2 }).notNull(),
    discountTotal: numeric('discount_total', { precision: 18, scale: 2 }).notNull().default('0.00'),
    taxTotal: numeric('tax_total', { precision: 18, scale: 2 }).notNull().default('0.00'),
    grandTotal: numeric('grand_total', { precision: 18, scale: 2 }).notNull(),
    paidTotal: numeric('paid_total', { precision: 18, scale: 2 }).notNull(),
    balanceDue: numeric('balance_due', { precision: 18, scale: 2 }).notNull().default('0.00'),
    changeGiven: numeric('change_given', { precision: 18, scale: 2 }).notNull().default('0.00'),
    reprintCount: integer('reprint_count').notNull().default(0),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('sales_tenant_receipt_idx').on(table.tenantId, table.receiptNumber),
    uniqueIndex('sales_tenant_idempotency_idx').on(table.tenantId, table.idempotencyKey),
    index('sales_tenant_created_idx').on(table.tenantId, table.createdAt),
  ]
);

// 21. Sale Items (with authoritative cost_snapshot at sale time)
export const saleItems = pgTable(
  'sale_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    saleId: uuid('sale_id')
      .notNull()
      .references(() => sales.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    unitId: uuid('unit_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    productName: text('product_name').notNull(),
    unitName: text('unit_name').notNull(),
    quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
    baseQuantity: numeric('base_quantity', { precision: 18, scale: 3 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 18, scale: 2 }).notNull(),
    costSnapshot: numeric('cost_snapshot', { precision: 18, scale: 2 }).notNull(),
    discount: numeric('discount', { precision: 18, scale: 2 }).notNull().default('0.00'),
    taxAmount: numeric('tax_amount', { precision: 18, scale: 2 }).notNull().default('0.00'),
    lineTotal: numeric('line_total', { precision: 18, scale: 2 }).notNull(),
    returnedQty: numeric('returned_qty', { precision: 18, scale: 3 }).notNull().default('0.000'),
  },
  (table) => [
    index('sale_items_sale_idx').on(table.saleId),
  ]
);

// 22. Payments (Split payments, customer credit repayments, refunds)
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    saleId: uuid('sale_id').references(() => sales.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    method: text('method').notNull(), // cash | mpesa | card | bank_transfer | credit
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    status: text('status').notNull().default('settled'), // settled | pending | refunded
    paymentType: text('payment_type').notNull().default('sale_payment'), // sale_payment | credit_repayment | refund
    providerReference: text('provider_reference'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('payments_tenant_created_idx').on(table.tenantId, table.createdAt),
    index('payments_sale_idx').on(table.saleId),
    uniqueIndex('payments_mpesa_provider_reference_unique_idx')
      .on(table.tenantId, table.providerReference)
      .where(sql`${table.method} = 'mpesa' AND ${table.providerReference} IS NOT NULL`),
  ]
);

// 23. Returns
export const returns = pgTable(
  'returns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    originalSaleId: uuid('original_sale_id')
      .notNull()
      .references(() => sales.id, { onDelete: 'restrict' }),
    returnNumber: text('return_number').notNull(),
    reason: text('reason').notNull(),
    refundMethod: text('refund_method').notNull(), // cash | mpesa | bank_transfer | credit_note
    refundAmount: numeric('refund_amount', { precision: 18, scale: 2 }).notNull(),
    status: text('status').notNull().default('completed'), // pending | completed
    processedBy: integer('processed_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('returns_tenant_no_idx').on(table.tenantId, table.returnNumber),
  ]
);

// 24. Return Items
export const returnItems = pgTable(
  'return_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    returnId: uuid('return_id')
      .notNull()
      .references(() => returns.id, { onDelete: 'cascade' }),
    saleItemId: uuid('sale_item_id')
      .notNull()
      .references(() => saleItems.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
    baseQuantity: numeric('base_quantity', { precision: 18, scale: 3 }).notNull(),
    condition: text('condition').notNull(), // sellable | damaged
    disposition: text('disposition').notNull(), // restocked | quarantined
    refundLineAmount: numeric('refund_line_amount', { precision: 18, scale: 2 }).notNull(),
  }
);

// 25. Expenses
export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    category: text('category').notNull(),
    payee: text('payee').notNull(),
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    paymentMethod: text('payment_method').notNull(),
    expenseDate: text('expense_date').notNull(),
    description: text('description'),
    attachmentRef: text('attachment_ref'),
    recordedBy: integer('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('expenses_tenant_date_idx').on(table.tenantId, table.expenseDate),
  ]
);

// 26. Audit Logs (Append-only)
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorEmail: text('actor_email'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    correlationId: text('correlation_id'),
    summary: jsonb('summary').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('audit_logs_tenant_created_idx').on(table.tenantId, table.createdAt),
  ]
);

// 27. Quotations (Proforma / Draft & Active Quotes - Never reduces stock until finalized to a sale)
export const quotations = pgTable(
  'quotations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    quoteNumber: text('quote_number').notNull(),
    status: text('status').notNull().default('draft'), // draft | active | converted | cancelled
    validUntil: text('valid_until'),
    subtotal: numeric('subtotal', { precision: 18, scale: 2 }).notNull().default('0.00'),
    discountTotal: numeric('discount_total', { precision: 18, scale: 2 }).notNull().default('0.00'),
    invoiceDiscount: numeric('invoice_discount', { precision: 18, scale: 2 }).notNull().default('0.00'),
    taxTotal: numeric('tax_total', { precision: 18, scale: 2 }).notNull().default('0.00'),
    grandTotal: numeric('grand_total', { precision: 18, scale: 2 }).notNull().default('0.00'),
    notes: text('notes'),
    convertedSaleId: uuid('converted_sale_id').references(() => sales.id, { onDelete: 'set null' }),
    convertedAt: timestamp('converted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('quotations_tenant_no_idx').on(table.tenantId, table.quoteNumber),
    index('quotations_tenant_status_idx').on(table.tenantId, table.status),
    index('quotations_tenant_created_idx').on(table.tenantId, table.createdAt),
  ]
);

// 28. Quotation Line Items
export const quotationItems = pgTable(
  'quotation_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    quotationId: uuid('quotation_id')
      .notNull()
      .references(() => quotations.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    unitId: uuid('unit_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    productName: text('product_name').notNull(),
    sku: text('sku').notNull(),
    unitName: text('unit_name').notNull(),
    unitCode: text('unit_code').notNull(),
    quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 18, scale: 2 }).notNull(),
    discount: numeric('discount', { precision: 18, scale: 2 }).notNull().default('0.00'),
    taxAmount: numeric('tax_amount', { precision: 18, scale: 2 }).notNull().default('0.00'),
    lineTotal: numeric('line_total', { precision: 18, scale: 2 }).notNull(),
  },
  (table) => [
    index('quotation_items_quote_idx').on(table.quotationId),
  ]
);

// Relations
export const tenantsRelations = relations(tenants, ({ many }) => ({
  branches: many(branches),
  tenantUsers: many(tenantUsers),
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(categories, {
    fields: [products.categoryId],
    references: [categories.id],
  }),
  baseUnit: one(unitsOfMeasure, {
    fields: [products.baseUnitId],
    references: [unitsOfMeasure.id],
  }),
  units: many(productUnits),
  balances: many(inventoryBalances),
}));

export const productUnitsRelations = relations(productUnits, ({ one }) => ({
  product: one(products, {
    fields: [productUnits.productId],
    references: [products.id],
  }),
  unit: one(unitsOfMeasure, {
    fields: [productUnits.unitId],
    references: [unitsOfMeasure.id],
  }),
}));

export const salesRelations = relations(sales, ({ one, many }) => ({
  branch: one(branches, { fields: [sales.branchId], references: [branches.id] }),
  customer: one(customers, { fields: [sales.customerId], references: [customers.id] }),
  items: many(saleItems),
  payments: many(payments),
}));

export const saleItemsRelations = relations(saleItems, ({ one }) => ({
  sale: one(sales, { fields: [saleItems.saleId], references: [sales.id] }),
  product: one(products, { fields: [saleItems.productId], references: [products.id] }),
  unit: one(unitsOfMeasure, { fields: [saleItems.unitId], references: [unitsOfMeasure.id] }),
}));

export const quotationsRelations = relations(quotations, ({ one, many }) => ({
  branch: one(branches, { fields: [quotations.branchId], references: [branches.id] }),
  customer: one(customers, { fields: [quotations.customerId], references: [customers.id] }),
  convertedSale: one(sales, { fields: [quotations.convertedSaleId], references: [sales.id] }),
  items: many(quotationItems),
}));

export const quotationItemsRelations = relations(quotationItems, ({ one }) => ({
  quotation: one(quotations, { fields: [quotationItems.quotationId], references: [quotations.id] }),
  product: one(products, { fields: [quotationItems.productId], references: [products.id] }),
  unit: one(unitsOfMeasure, { fields: [quotationItems.unitId], references: [unitsOfMeasure.id] }),
}));
