import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  branches,
  cashierShifts,
  categories,
  customers,
  expenses,
  goodsReceiptItems,
  goodsReceipts,
  inventoryBalances,
  payments,
  products,
  productUnits,
  purchaseOrderItems,
  purchaseOrders,
  saleItems,
  sales,
  stockMovements,
  suppliers,
  tenants,
  tenantUsers,
  unitsOfMeasure,
} from '../db/schema.ts';
import { DbUser } from './middleware.ts';
import { ROLE_PERMISSIONS } from './rbac.ts';

export async function bootstrapInitialTenantIfEmpty(user: DbUser) {
  const existingMemberships = await db
    .select()
    .from(tenantUsers)
    .where(eq(tenantUsers.email, user.email));

  if (existingMemberships.length > 0) {
    return existingMemberships[0].tenantId;
  }

  // If no membership found for this email, check if any tenant already exists in the system
  const allTenants = await db.select().from(tenants).limit(1);
  if (allTenants.length > 0) {
    const defaultTenant = allTenants[0];
    const [hqBranch] = await db
      .select()
      .from(branches)
      .where(eq(branches.tenantId, defaultTenant.id))
      .limit(1);

    // Auto-link this user as an active owner/manager so they never get locked out
    await db.insert(tenantUsers).values({
      tenantId: defaultTenant.id,
      userId: user.id,
      email: user.email,
      displayName: user.fullName || 'Business Owner',
      role: 'owner',
      defaultBranchId: hqBranch?.id || null,
      permissions: ROLE_PERMISSIONS.owner,
      status: 'active',
    }).onConflictDoNothing();

    return defaultTenant.id;
  }

  return await db.transaction(async (tx) => {
    const slugBase = 'bentos-hardware-' + user.id;
    const [tenant] = await tx
      .insert(tenants)
      .values({
        name: 'Bentos Hardware',
        slug: slugBase,
        deploymentMode: 'centralized',
        licenseTier: 'enterprise',
        status: 'active',
        currency: 'KES',
        timezone: 'Africa/Nairobi',
        taxRate: '16.00',
        taxMode: 'inclusive',
        allowNegativeStock: false,
        enableShifts: true,
        receiptHeader: 'BENTOS HARDWARE',
        receiptFooter: 'Prices VAT inclusive where applicable. Retain receipt for returns within 7 days.',
        phone: '+254 712 345 678',
        email: user.email,
        address: 'Nairobi, Kenya',
        taxPin: 'P051849201K',
      })
      .returning();

    const [hqBranch] = await tx
      .insert(branches)
      .values([
        {
          tenantId: tenant.id,
          name: 'Bentos Hardware',
          code: 'MAIN',
          address: 'Nairobi, Kenya',
          phone: '+254 712 345 678',
        },
      ])
      .returning();

    await tx.insert(tenantUsers).values([
      {
        tenantId: tenant.id,
        userId: user.id,
        email: user.email,
        displayName: user.fullName || 'Business Owner',
        role: 'owner',
        defaultBranchId: hqBranch.id,
        permissions: ROLE_PERMISSIONS.owner,
        status: 'active',
      },
      {
        tenantId: tenant.id,
        email: 'manager@bentoshardware.co.ke',
        displayName: 'Grace Wanjiku',
        role: 'manager',
        defaultBranchId: hqBranch.id,
        permissions: ROLE_PERMISSIONS.manager,
        status: 'active',
      },
      {
        tenantId: tenant.id,
        email: 'cashier1@bentoshardware.co.ke',
        displayName: 'Peter Omondi',
        role: 'cashier',
        defaultBranchId: hqBranch.id,
        permissions: ROLE_PERMISSIONS.cashier,
        status: 'active',
      },
      {
        tenantId: tenant.id,
        email: 'store@bentoshardware.co.ke',
        displayName: 'Samuel Kiprop',
        role: 'storekeeper',
        defaultBranchId: hqBranch.id,
        permissions: ROLE_PERMISSIONS.storekeeper,
        status: 'active',
      },
    ]);

    const catRows = await tx
      .insert(categories)
      .values([
        { tenantId: tenant.id, name: 'Cement & Masonry', description: 'Portland cement, lime, and aggregates' },
        { tenantId: tenant.id, name: 'Steel & Rebar', description: 'Deformed bars, angle lines, hollow sections' },
        { tenantId: tenant.id, name: 'Electrical & Cable', description: 'Twin & earth cables, conduits, switchgear' },
        { tenantId: tenant.id, name: 'Paints & Coatings', description: 'Emulsions, gloss, primers, thinners' },
        { tenantId: tenant.id, name: 'Plumbing & Pipes', description: 'PPR pipes, PVC waste pipes, brass valves' },
        { tenantId: tenant.id, name: 'Fasteners & Nails', description: 'Wire nails, roofing nails, bolts, screws' },
        { tenantId: tenant.id, name: 'Hand & Power Tools', description: 'Drills, grinders, masonry trowels, levels' },
      ])
      .returning();

    const catMap = Object.fromEntries(catRows.map((c) => [c.name, c.id]));

    const uomRows = await tx
      .insert(unitsOfMeasure)
      .values([
        { tenantId: tenant.id, code: 'PCS', name: 'Piece', precision: 0 },
        { tenantId: tenant.id, code: 'PKT', name: 'Packet', precision: 0 },
        { tenantId: tenant.id, code: 'BOX', name: 'Box', precision: 0 },
        { tenantId: tenant.id, code: 'CTN', name: 'Carton', precision: 0 },
        { tenantId: tenant.id, code: 'DOZ', name: 'Dozen', precision: 0 },
        { tenantId: tenant.id, code: 'PRS', name: 'Pair', precision: 0 },
        { tenantId: tenant.id, code: 'SET', name: 'Set', precision: 0 },
        { tenantId: tenant.id, code: 'BAG', name: 'Bag', precision: 0 },
        { tenantId: tenant.id, code: 'KG', name: 'Kilogram', precision: 2 },
        { tenantId: tenant.id, code: 'MTR', name: 'Metre', precision: 2 },
        { tenantId: tenant.id, code: 'FT', name: 'Foot', precision: 2 },
        { tenantId: tenant.id, code: 'LGH', name: 'Length', precision: 0 },
        { tenantId: tenant.id, code: 'SHT', name: 'Sheet', precision: 0 },
        { tenantId: tenant.id, code: 'ROL', name: 'Roll', precision: 0 },
        { tenantId: tenant.id, code: 'BND', name: 'Bundle', precision: 0 },
        { tenantId: tenant.id, code: 'PLT', name: 'Pallet', precision: 0 },
        { tenantId: tenant.id, code: 'LTR', name: 'Litre', precision: 2 },
        { tenantId: tenant.id, code: 'TIN', name: 'Tin', precision: 0 },
        { tenantId: tenant.id, code: 'BKT', name: 'Bucket', precision: 0 },
        { tenantId: tenant.id, code: 'CAN', name: 'Can / Tube', precision: 0 },
        { tenantId: tenant.id, code: 'DRM', name: 'Drum', precision: 0 },
      ])
      .returning();

    const uomMap = Object.fromEntries(uomRows.map((u) => [u.code, u.id]));

    const productDefs = [
      {
        sku: 'CEM-NGV-50',
        barcode: '6161100010011',
        name: 'Bamburi Nguvu Cement 50kg',
        category: 'Cement & Masonry',
        baseUnit: 'BAG',
        cost: '640.00',
        price: '750.00',
        reorder: '40.000',
        hqQty: '220.000',
        westQty: '95.000',
        altUnits: [{ code: 'PLT', factor: '50.000', price: '36500.00', barcode: '6161100010012' }],
      },
      {
        sku: 'ELC-TWE-25',
        barcode: '6161100020018',
        name: 'Twin & Earth Electrical Cable 2.5mm',
        category: 'Electrical & Cable',
        baseUnit: 'MTR',
        cost: '92.00',
        price: '125.00',
        reorder: '100.000',
        hqQty: '850.000',
        westQty: '300.000',
        altUnits: [{ code: 'ROL', factor: '100.000', price: '11800.00', barcode: '6161100020019' }],
      },
      {
        sku: 'FST-NL4-KG',
        barcode: '6161100030024',
        name: 'Ordinary Wire Nails 4-Inch',
        category: 'Fasteners & Nails',
        baseUnit: 'KG',
        cost: '165.00',
        price: '220.00',
        reorder: '25.000',
        hqQty: '140.000',
        westQty: '18.000',
        altUnits: [{ code: 'PKT', factor: '0.500', price: '115.00', barcode: '6161100030025' }],
      },
      {
        sku: 'PNT-SLK-WH',
        barcode: '6161100040031',
        name: 'Crown Silk Vinyl Emulsion White',
        category: 'Paints & Coatings',
        baseUnit: 'LTR',
        cost: '580.00',
        price: '760.00',
        reorder: '20.000',
        hqQty: '96.000',
        westQty: '48.000',
        altUnits: [{ code: 'TIN', factor: '4.000', price: '2950.00', barcode: '6161100040032' }],
      },
      {
        sku: 'PLM-PPR-20',
        barcode: '6161100050048',
        name: 'PPR Cold/Hot Water Pipe 20mm PN20',
        category: 'Plumbing & Pipes',
        baseUnit: 'MTR',
        cost: '78.00',
        price: '110.00',
        reorder: '80.000',
        hqQty: '480.000',
        westQty: '240.000',
        altUnits: [{ code: 'BND', factor: '60.000', price: '6300.00', barcode: '6161100050049' }],
      },
      {
        sku: 'STL-RBR-D12',
        barcode: '6161100060055',
        name: 'Deformed Steel Rebar D12 (12m Length)',
        category: 'Steel & Rebar',
        baseUnit: 'PCS',
        cost: '1180.00',
        price: '1420.00',
        reorder: '30.000',
        hqQty: '165.000',
        westQty: '22.000',
        altUnits: [{ code: 'BND', factor: '10.000', price: '13900.00', barcode: '6161100060056' }],
      },
      {
        sku: 'TLS-GRN-750',
        barcode: '6161100070062',
        name: 'Bosch GWS 750 Angle Grinder 115mm',
        category: 'Hand & Power Tools',
        baseUnit: 'PCS',
        cost: '6400.00',
        price: '8250.00',
        reorder: '5.000',
        hqQty: '14.000',
        westQty: '4.000',
        altUnits: [],
      },
      {
        sku: 'PLM-VLV-05',
        barcode: '6161100080079',
        name: 'Pegler Brass Gate Valve 1/2-Inch',
        category: 'Plumbing & Pipes',
        baseUnit: 'PCS',
        cost: '490.00',
        price: '680.00',
        reorder: '15.000',
        hqQty: '12.000',
        westQty: '0.000',
        altUnits: [],
      },
    ];

    const insertedProducts: (typeof products.$inferSelect)[] = [];

    for (const def of productDefs) {
      const [prod] = await tx
        .insert(products)
        .values({
          tenantId: tenant.id,
          sku: def.sku,
          barcode: def.barcode,
          name: def.name,
          categoryId: catMap[def.category],
          baseUnitId: uomMap[def.baseUnit],
          purchaseCost: def.cost,
          sellingPrice: def.price,
          taxable: true,
          reorderThreshold: def.reorder,
        })
        .returning();

      insertedProducts.push(prod);

      // Base unit entry in product_units
      await tx.insert(productUnits).values({
        tenantId: tenant.id,
        productId: prod.id,
        unitId: uomMap[def.baseUnit],
        baseFactor: '1.000',
        sellingPrice: def.price,
        barcode: def.barcode,
        isDefaultSaleUnit: true,
        isDefaultPurchaseUnit: true,
      });

      for (const alt of def.altUnits) {
        await tx.insert(productUnits).values({
          tenantId: tenant.id,
          productId: prod.id,
          unitId: uomMap[alt.code],
          baseFactor: alt.factor,
          sellingPrice: alt.price,
          barcode: alt.barcode,
          isDefaultSaleUnit: false,
          isDefaultPurchaseUnit: false,
        });
      }

      // Opening balance & ledger movement for the single shop
      await tx.insert(inventoryBalances).values([
        {
          tenantId: tenant.id,
          branchId: hqBranch.id,
          productId: prod.id,
          quantity: def.hqQty,
        },
      ]);

      await tx.insert(stockMovements).values([
        {
          tenantId: tenant.id,
          branchId: hqBranch.id,
          productId: prod.id,
          quantityDelta: def.hqQty,
          balanceAfter: def.hqQty,
          movementType: 'opening',
          sourceType: 'onboarding',
          sourceId: 'OPENING-MAIN',
          reason: 'Verified opening stock balance',
          actorUserId: user.id,
        },
      ]);
    }

    const supplierRows = await tx
      .insert(suppliers)
      .values([
        {
          tenantId: tenant.id,
          name: 'Bamburi Cement Distributors Ltd',
          contactPerson: 'David Kariuki',
          phone: '+254 720 441 880',
          email: 'orders@bamburidist.co.ke',
          taxPin: 'P051120982M',
          paymentTerms: 'Net 30',
          address: 'Athi River Depot, Mombasa Road',
        },
        {
          tenantId: tenant.id,
          name: 'East African Cables & Switchgear PLC',
          contactPerson: 'Beatrice Muthoni',
          phone: '+254 733 512 904',
          email: 'trade@eacables.co.ke',
          taxPin: 'P000592811Q',
          paymentTerms: 'Net 15',
          address: 'Kitui Road, Industrial Area',
        },
        {
          tenantId: tenant.id,
          name: 'Apex Steel & Fasteners Wholesalers',
          contactPerson: 'Hassan Abdalla',
          phone: '+254 711 820 330',
          email: 'sales@apexsteel.co.ke',
          taxPin: 'P051908114R',
          paymentTerms: 'Cash on Delivery',
          address: 'Lunga Lunga Road, Nairobi',
        },
      ])
      .returning();

    const customerRows = await tx
      .insert(customers)
      .values([
        {
          tenantId: tenant.id,
          name: 'Kamau Builders & Contractors Ltd',
          phone: '+254 722 310 445',
          email: 'procurement@kamaubuilders.co.ke',
          address: 'Kilimani Site Office, Nairobi',
          creditLimit: '250000.00',
          allowCredit: true,
        },
        {
          tenantId: tenant.id,
          name: 'Mombasa Road Civil Works',
          phone: '+254 734 881 200',
          email: 'accounts@mrcivil.co.ke',
          address: 'Syokimau Yard',
          creditLimit: '150000.00',
          allowCredit: true,
        },
        {
          tenantId: tenant.id,
          name: 'Nairobi Artisan Plumbers Co-op',
          phone: '+254 708 119 774',
          email: 'coop@nairobiplumbers.org',
          address: 'Ngara Workshop',
          creditLimit: '0.00',
          allowCredit: false,
        },
      ])
      .returning();

    // Open an active cashier shift on HQ
    const [shift] = await tx
      .insert(cashierShifts)
      .values({
        tenantId: tenant.id,
        branchId: hqBranch.id,
        cashierUserId: user.id,
        status: 'open',
        openingFloat: '5000.00',
        cashSalesTotal: '15000.00',
        expectedCash: '20000.00',
      })
      .returning();

    // Create sample completed sales for dashboard & reports
    const cementProd = insertedProducts[0];
    const cableProd = insertedProducts[1];

    const [sale1] = await tx
      .insert(sales)
      .values({
        tenantId: tenant.id,
        branchId: hqBranch.id,
        shiftId: shift.id,
        customerId: customerRows[0].id,
        cashierUserId: user.id,
        receiptNumber: 'BH0001',
        status: 'completed',
        subtotal: '15000.00',
        discountTotal: '0.00',
        taxTotal: '2068.97',
        grandTotal: '15000.00',
        paidTotal: '15000.00',
        balanceDue: '0.00',
        changeGiven: '0.00',
      })
      .returning();

    await tx.insert(saleItems).values({
      tenantId: tenant.id,
      saleId: sale1.id,
      productId: cementProd.id,
      unitId: uomMap['BAG'],
      productName: cementProd.name,
      unitName: 'Bag (50kg)',
      quantity: '20.000',
      baseQuantity: '20.000',
      unitPrice: '750.00',
      costSnapshot: '640.00',
      discount: '0.00',
      taxAmount: '2068.97',
      lineTotal: '15000.00',
    });

    await tx.insert(payments).values({
      tenantId: tenant.id,
      saleId: sale1.id,
      customerId: customerRows[0].id,
      method: 'cash',
      amount: '15000.00',
      status: 'settled',
      paymentType: 'sale_payment',
      createdBy: user.id,
    });

    const [sale2] = await tx
      .insert(sales)
      .values({
        tenantId: tenant.id,
        branchId: hqBranch.id,
        shiftId: shift.id,
        customerId: customerRows[1].id,
        cashierUserId: user.id,
        receiptNumber: 'BH0002',
        status: 'completed',
        subtotal: '23600.00',
        discountTotal: '0.00',
        taxTotal: '3255.17',
        grandTotal: '23600.00',
        paidTotal: '10000.00',
        balanceDue: '13600.00',
        changeGiven: '0.00',
      })
      .returning();

    await tx.insert(saleItems).values({
      tenantId: tenant.id,
      saleId: sale2.id,
      productId: cableProd.id,
      unitId: uomMap['ROL'],
      productName: cableProd.name,
      unitName: 'Roll',
      quantity: '2.000',
      baseQuantity: '200.000',
      unitPrice: '11800.00',
      costSnapshot: '92.00',
      discount: '0.00',
      taxAmount: '3255.17',
      lineTotal: '23600.00',
    });

    await tx.insert(payments).values([
      {
        tenantId: tenant.id,
        saleId: sale2.id,
        customerId: customerRows[1].id,
        method: 'mpesa',
        amount: '10000.00',
        status: 'settled',
        paymentType: 'sale_payment',
        providerReference: 'SLK89201MP',
        createdBy: user.id,
      },
      {
        tenantId: tenant.id,
        saleId: sale2.id,
        customerId: customerRows[1].id,
        method: 'credit',
        amount: '13600.00',
        status: 'settled',
        paymentType: 'sale_payment',
        providerReference: 'CREDIT-ACCT',
        createdBy: user.id,
      },
    ]);

    // Create sample Purchase Order & partial goods receipt
    const [po1] = await tx
      .insert(purchaseOrders)
      .values({
        tenantId: tenant.id,
        branchId: hqBranch.id,
        supplierId: supplierRows[0].id,
        poNumber: 'PO-2026-0001',
        status: 'partial',
        totalAmount: '64000.00',
        receivedAmount: '32000.00',
        paidAmount: '20000.00',
        invoiceNumber: 'INV-BC-8841',
        notes: 'Monthly cement restock - split delivery',
        createdBy: user.id,
      })
      .returning();

    const [poItem1] = await tx
      .insert(purchaseOrderItems)
      .values({
        tenantId: tenant.id,
        purchaseOrderId: po1.id,
        productId: cementProd.id,
        unitId: uomMap['BAG'],
        orderedQty: '100.000',
        receivedQty: '50.000',
        unitCost: '640.00',
        lineTotal: '64000.00',
      })
      .returning();

    const [gr1] = await tx
      .insert(goodsReceipts)
      .values({
        tenantId: tenant.id,
        branchId: hqBranch.id,
        purchaseOrderId: po1.id,
        receiptNo: 'GRN-2026-0001',
        notes: 'First truckload accepted in good condition',
        receivedBy: user.id,
      })
      .returning();

    await tx.insert(goodsReceiptItems).values({
      tenantId: tenant.id,
      goodsReceiptId: gr1.id,
      poItemId: poItem1.id,
      productId: cementProd.id,
      unitId: uomMap['BAG'],
      acceptedQty: '50.000',
      rejectedQty: '0.000',
      baseQtyAdded: '50.000',
    });

    // Sample Expenses
    const todayStr = new Date().toISOString().slice(0, 10);
    await tx.insert(expenses).values([
      {
        tenantId: tenant.id,
        branchId: hqBranch.id,
        category: 'Transport & Delivery',
        payee: 'Mombasa Rd Haulage Co.',
        amount: '4500.00',
        paymentMethod: 'mpesa',
        expenseDate: todayStr,
        description: 'Forklift fuel and local site delivery hire',
        attachmentRef: 'EXP-DOC-104',
        recordedBy: user.id,
      },
      {
        tenantId: tenant.id,
        branchId: hqBranch.id,
        category: 'Utilities',
        payee: 'Kenya Power & Lighting',
        amount: '6800.00',
        paymentMethod: 'bank_transfer',
        expenseDate: todayStr,
        description: 'Monthly warehouse power billing',
        attachmentRef: 'KPLC-NOV-26',
        recordedBy: user.id,
      },
    ]);

    await tx.insert(auditLogs).values({
      tenantId: tenant.id,
      branchId: hqBranch.id,
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'TENANT_PROVISIONED',
      entityType: 'tenant',
      entityId: tenant.id,
      summary: {
        name: tenant.name,
        branchesSeeded: 1,
        productsSeeded: insertedProducts.length,
      },
    });

    return tenant.id;
  });
}
