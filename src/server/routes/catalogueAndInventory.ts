import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { and, desc, eq, ilike, inArray, notInArray, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  branches,
  categories,
  customers,
  goodsReceipts,
  inventoryBalances,
  productImages,
  products,
  productUnits,
  purchaseOrderItems,
  purchaseOrders,
  returns,
  saleItems,
  sales,
  stockMovements,
  stockTransfers,
  suppliers,
  unitsOfMeasure,
  users,
} from '../../db/schema.ts';
import { fromCents, fromMilli, isWholeMilli, multiplyQtyByFactor, toCents, toMilli } from '../decimal.ts';
import { parseProductFile } from '../importParser.ts';
import { detectImageMimeType, fetchProductImageWithAi } from '../aiImageFetcher.ts';
import { AuthRequest, canAccessBranch, requireAuth, requirePermission, requireTenantContext, verifyBranchBelongsToTenant } from '../middleware.ts';

export const catalogueAndInventoryRouter = Router();

const ALLOWED_EXTENSIONS = ['.pdf', '.xlsx', '.xls', '.csv'];

const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB
  },
  fileFilter: (_req, file, cb) => {
    const lower = (file.originalname || '').toLowerCase();
    const ok = ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    if (!ok) {
      cb(new Error('Unsupported file type. Upload a PDF (.pdf), Excel (.xlsx, .xls), or CSV (.csv) file.'));
      return;
    }
    cb(null, true);
  },
});

function handleImportUpload(req: Request, res: Response, next: NextFunction) {
  importUpload.single('file')(req, res, (err: unknown) => {
    if (err) {
      const msg = (err as Error)?.message || 'File upload failed.';
      return res.status(400).json({ error: msg });
    }
    next();
  });
}

const IMAGE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeImageUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\/api\/v1\/product-images\/[0-9a-f-]{36}$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB
  },
});

function handleImageUpload(req: Request, res: Response, next: NextFunction) {
  imageUpload.single('file')(req, res, (err: unknown) => {
    if (err) {
      const msg = (err as Error)?.message || 'Image upload failed.';
      return res.status(400).json({ error: msg });
    }
    next();
  });
}

// POST /api/v1/products/images (Upload product reference photo)
catalogueAndInventoryRouter.post(
  '/products/images',
  requireAuth,
  requireTenantContext,
  requirePermission('products:manage'),
  handleImageUpload,
  async (req: AuthRequest, res) => {
    try {
      const file = req.file;
      if (!file || !file.buffer?.length) {
        return res.status(400).json({ error: 'Please choose an image file to upload.' });
      }
      const mimeType = detectImageMimeType(file.buffer);
      if (!mimeType) {
        return res.status(400).json({
          error: 'Unsupported image format. Please upload a JPG, PNG, WebP, or GIF image.',
        });
      }

      const [saved] = await db
        .insert(productImages)
        .values({
          tenantId: req.tenant!.id,
          mimeType,
          imageData: file.buffer.toString('base64'),
          fileSize: file.buffer.length,
          createdBy: req.dbUser!.id,
        })
        .returning({ id: productImages.id, mimeType: productImages.mimeType, fileSize: productImages.fileSize });

      res.status(201).json({
        data: {
          id: saved.id,
          imageUrl: `/api/v1/product-images/${saved.id}`,
          mimeType: saved.mimeType,
          fileSize: saved.fileSize,
        },
      });
    } catch (err) {
      console.error('Error uploading product image:', err);
      res.status(500).json({ error: 'Failed to save product image.' });
    }
  }
);

// POST /api/v1/products/fetch-image-ai (Fetch product photo from web using AI search grounding)
catalogueAndInventoryRouter.post(
  '/products/fetch-image-ai',
  requireAuth,
  requireTenantContext,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const { productId, productName, sku, categoryName, customQuery, saveToProduct } = req.body || {};

      const queryText = String(customQuery || productName || '').trim();
      if (!queryText) {
        return res.status(400).json({ error: 'Enter a product name or search term before fetching an image.' });
      }

      const fetched = await fetchProductImageWithAi({
        productName: String(productName || queryText).trim(),
        sku: typeof sku === 'string' ? sku.trim() : undefined,
        categoryName: typeof categoryName === 'string' ? categoryName.trim() : undefined,
        customQuery: typeof customQuery === 'string' && customQuery.trim() ? customQuery.trim() : undefined,
      });

      const [saved] = await db
        .insert(productImages)
        .values({
          tenantId,
          mimeType: fetched.mimeType,
          imageData: fetched.buffer.toString('base64'),
          fileSize: fetched.buffer.length,
          createdBy: req.dbUser!.id,
        })
        .returning({ id: productImages.id, mimeType: productImages.mimeType, fileSize: productImages.fileSize });

      const imageUrl = `/api/v1/product-images/${saved.id}`;

      if (saveToProduct && typeof productId === 'string' && IMAGE_UUID_RE.test(productId)) {
        await db
          .update(products)
          .set({ imageUrl })
          .where(and(eq(products.id, productId), eq(products.tenantId, tenantId)));
      }

      res.status(201).json({
        data: {
          id: saved.id,
          imageUrl,
          mimeType: saved.mimeType,
          fileSize: saved.fileSize,
          sourceUrl: fetched.sourceUrl,
          sourceTitle: fetched.sourceTitle,
          searchQueries: fetched.searchQueries,
        },
      });
    } catch (err: unknown) {
      const message = (err as Error)?.message || 'Failed to fetch product image with AI.';
      const status =
        (err as { statusCode?: number })?.statusCode ||
        (message.includes('GEMINI_API_KEY') ? 422 : 500);
      if (status >= 500) {
        console.error('AI image fetch error:', err);
      }
      res.status(status).json({ error: message });
    }
  }
);

// GET /api/v1/product-images/:imageId (Serve stored product photo)
catalogueAndInventoryRouter.get('/product-images/:imageId', async (req, res) => {
  try {
    const { imageId } = req.params;
    if (!IMAGE_UUID_RE.test(imageId)) {
      return res.status(404).end();
    }
    const [row] = await db
      .select({ mimeType: productImages.mimeType, imageData: productImages.imageData })
      .from(productImages)
      .where(eq(productImages.id, imageId));

    if (!row) {
      return res.status(404).end();
    }
    const buf = Buffer.from(row.imageData, 'base64');
    res.setHeader('Content-Type', row.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(buf);
  } catch (err) {
    console.error('Error serving product image:', err);
    res.status(500).end();
  }
});

// Categories
catalogueAndInventoryRouter.get('/categories', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(categories)
      .where(eq(categories.tenantId, req.tenant!.id))
      .orderBy(categories.name);
    res.json({ data: rows });
  } catch (err) {
    console.error('Error listing categories:', err);
    res.status(500).json({ error: 'Failed to load categories.' });
  }
});

catalogueAndInventoryRouter.post(
  '/categories',
  requireAuth,
  requireTenantContext,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const { name, description } = req.body;
      if (!name?.trim()) {
        return res.status(400).json({ error: 'Category name is required.' });
      }
      const [created] = await db
        .insert(categories)
        .values({
          tenantId: req.tenant!.id,
          name: name.trim(),
          description: description?.trim() || null,
        })
        .returning();
      res.status(201).json({ data: created });
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === '23505') {
        return res.status(409).json({ error: 'A category with this name already exists.' });
      }
      console.error('Error creating category:', err);
      res.status(500).json({ error: 'Failed to create category.' });
    }
  }
);

catalogueAndInventoryRouter.patch(
  '/categories/:id',
  requireAuth,
  requireTenantContext,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const categoryId = req.params.id;
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (!UUID_RE.test(categoryId)) {
        return res.status(400).json({ error: 'Invalid category ID.' });
      }

      const [existing] = await db
        .select()
        .from(categories)
        .where(and(eq(categories.id, categoryId), eq(categories.tenantId, tenantId)));

      if (!existing) {
        return res.status(404).json({ error: 'Category not found.' });
      }

      const { name, description } = req.body;
      const nextName = name !== undefined ? String(name).trim() : existing.name;
      if (!nextName) {
        return res.status(400).json({ error: 'Category name is required.' });
      }

      const nextDescription =
        description !== undefined
          ? typeof description === 'string' && description.trim()
            ? description.trim()
            : null
          : existing.description;

      const [updated] = await db
        .update(categories)
        .set({
          name: nextName,
          description: nextDescription,
        })
        .where(and(eq(categories.id, categoryId), eq(categories.tenantId, tenantId)))
        .returning();

      await db.insert(auditLogs).values({
        tenantId,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'CATEGORY_UPDATED',
        entityType: 'category',
        entityId: updated.id,
        summary: {
          previousName: existing.name,
          name: updated.name,
          description: updated.description,
        },
      });

      res.json({ data: updated });
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === '23505') {
        return res.status(409).json({ error: 'A category with this name already exists.' });
      }
      console.error('Error updating category:', err);
      res.status(500).json({ error: 'Failed to update category.' });
    }
  }
);

// Units of Measure
catalogueAndInventoryRouter.get('/units', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(unitsOfMeasure)
      .where(eq(unitsOfMeasure.tenantId, req.tenant!.id))
      .orderBy(unitsOfMeasure.code);
    res.json({ data: rows });
  } catch (err) {
    console.error('Error listing units:', err);
    res.status(500).json({ error: 'Failed to load units of measure.' });
  }
});

catalogueAndInventoryRouter.post(
  '/units',
  requireAuth,
  requireTenantContext,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const { code, name, precision = 2 } = req.body;
      if (!code?.trim() || !name?.trim()) {
        return res.status(400).json({ error: 'Unit code and name are required.' });
      }
      const [created] = await db
        .insert(unitsOfMeasure)
        .values({
          tenantId: req.tenant!.id,
          code: code.trim().toUpperCase(),
          name: name.trim(),
          precision: Number(precision) || 0,
        })
        .returning();
      res.status(201).json({ data: created });
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === '23505') {
        return res.status(409).json({ error: 'A unit with this code already exists.' });
      }
      console.error('Error creating unit:', err);
      res.status(500).json({ error: 'Failed to create unit.' });
    }
  }
);

catalogueAndInventoryRouter.patch(
  '/units/:id',
  requireAuth,
  requireTenantContext,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const unitId = req.params.id;
      const { code, name, precision } = req.body;

      const [existing] = await db
        .select()
        .from(unitsOfMeasure)
        .where(and(eq(unitsOfMeasure.id, unitId), eq(unitsOfMeasure.tenantId, tenantId)));

      if (!existing) {
        return res.status(404).json({ error: 'Unit of measure not found.' });
      }

      const nextCode = code !== undefined ? String(code).trim().toUpperCase() : existing.code;
      const nextName = name !== undefined ? String(name).trim() : existing.name;
      const nextPrecision =
        precision !== undefined ? Math.min(3, Math.max(0, Math.round(Number(precision) || 0))) : existing.precision;

      if (!nextCode || !nextName) {
        return res.status(400).json({ error: 'Unit code and name are required.' });
      }

      const [updated] = await db
        .update(unitsOfMeasure)
        .set({
          code: nextCode,
          name: nextName,
          precision: nextPrecision,
        })
        .where(and(eq(unitsOfMeasure.id, unitId), eq(unitsOfMeasure.tenantId, tenantId)))
        .returning();

      await db.insert(auditLogs).values({
        tenantId,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'UNIT_UPDATED',
        entityType: 'unit_of_measure',
        entityId: updated.id,
        summary: {
          previousCode: existing.code,
          newCode: updated.code,
          previousName: existing.name,
          newName: updated.name,
          precision: updated.precision,
        },
      });

      res.json({ data: updated });
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === '23505') {
        return res.status(409).json({ error: 'A unit with this code already exists.' });
      }
      console.error('Error updating unit:', err);
      res.status(500).json({ error: 'Failed to update unit.' });
    }
  }
);

// Products (List with units, category, and branch balances)
catalogueAndInventoryRouter.get('/products', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const search = (req.query.search as string)?.trim() || '';
    const includeArchived = req.query.includeArchived === 'true';

    const whereConditions = [eq(products.tenantId, tenantId)];
    if (!includeArchived) {
      whereConditions.push(eq(products.isArchived, false));
    }
    if (search) {
      whereConditions.push(
        or(
          ilike(products.name, `%${search}%`),
          ilike(products.sku, `%${search}%`),
          ilike(products.barcode, `%${search}%`)
        )!
      );
    }

    const prodRows = await db
      .select()
      .from(products)
      .where(and(...whereConditions))
      .orderBy(products.name);

    const productIds = prodRows.map((product) => product.id);
    const [catRows, uomRows, puRows, balRows] = await Promise.all([
      db.select().from(categories).where(eq(categories.tenantId, tenantId)),
      db.select().from(unitsOfMeasure).where(eq(unitsOfMeasure.tenantId, tenantId)),
      productIds.length
        ? db.select().from(productUnits).where(
            and(eq(productUnits.tenantId, tenantId), inArray(productUnits.productId, productIds))
          )
        : Promise.resolve([]),
      productIds.length
        ? db.select().from(inventoryBalances).where(
            and(eq(inventoryBalances.tenantId, tenantId), inArray(inventoryBalances.productId, productIds))
          )
        : Promise.resolve([]),
    ]);

    const catMap = new Map(catRows.map((c) => [c.id, c]));
    const uomMap = new Map(uomRows.map((u) => [u.id, u]));
    const unitsByProduct = new Map<string, Array<(typeof puRows)[number] & { unit: (typeof uomRows)[number] | null }>>();
    const balancesByProduct = new Map<string, typeof balRows>();

    // Group once in linear time instead of filtering the full units and
    // balances arrays again for every product in the catalogue.
    for (const pu of puRows) {
      const productUnitsForProduct = unitsByProduct.get(pu.productId) || [];
      productUnitsForProduct.push({ ...pu, unit: uomMap.get(pu.unitId) || null });
      unitsByProduct.set(pu.productId, productUnitsForProduct);
    }
    for (const balance of balRows) {
      const productBalances = balancesByProduct.get(balance.productId) || [];
      productBalances.push(balance);
      balancesByProduct.set(balance.productId, productBalances);
    }

    const enriched = prodRows.map((p) => ({
      ...p,
      category: p.categoryId ? catMap.get(p.categoryId) || null : null,
      baseUnit: uomMap.get(p.baseUnitId) || null,
      units: unitsByProduct.get(p.id) || [],
      balances: balancesByProduct.get(p.id) || [],
    }));

    res.json({ data: enriched });
  } catch (err) {
    console.error('Error listing products:', err);
    res.status(500).json({ error: 'Failed to load product catalogue.' });
  }
});

// Create Product with conversions and optional opening stock
catalogueAndInventoryRouter.post(
  '/products',
  requireAuth,
  requireTenantContext,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const {
        sku,
        barcode,
        name,
        description,
        categoryId,
        baseUnitId,
        defaultSaleUnitId,
        purchaseCost,
        sellingPrice,
        taxable = true,
        allowDecimalQuantity = true,
        reorderThreshold = '10',
        imageUrl,
        altUnits = [],
        openingStock = [],
      } = req.body;

      if (!sku?.trim() || !name?.trim() || !baseUnitId) {
        return res.status(400).json({ error: 'SKU, product name, and base unit are required.' });
      }

      const allowDecimals = allowDecimalQuantity !== false;
      const costCents = toCents(purchaseCost);
      const priceCents = toCents(sellingPrice);
      const reorderMilli = toMilli(reorderThreshold);

      if (costCents < 0 || priceCents < 0 || reorderMilli < 0) {
        return res.status(422).json({ error: 'Costs, prices, and thresholds cannot be negative.' });
      }
      if (!allowDecimals && !isWholeMilli(reorderMilli)) {
        return res.status(422).json({
          error: `"${name.trim()}" does not allow decimal quantities. Reorder threshold must be a whole number.`,
        });
      }
      if (!req.branchAccessAll && Array.isArray(openingStock) && openingStock.some((entry: { branchId?: string }) =>
        typeof entry.branchId !== 'string' || !canAccessBranch(req, entry.branchId)
      )) {
        return res.status(403).json({ error: 'Opening stock can only be initialized for your assigned branches.' });
      }
      if (!allowDecimals && Array.isArray(openingStock)) {
        for (const o of openingStock) {
          const openMilli = Math.max(0, toMilli(o?.quantity));
          if (openMilli > 0 && !isWholeMilli(openMilli)) {
            return res.status(422).json({
              error: `"${name.trim()}" does not allow decimal quantities. Opening stock must be a whole number.`,
            });
          }
        }
      }

      const safeImageUrl = sanitizeImageUrl(imageUrl);

      const cleanAlts: Array<{
        unitId: string;
        baseFactor: string;
        sellingPrice: string;
        barcode: string | null;
        isDefaultPurchaseUnit: boolean;
      }> = [];
      const seenAltIds = new Set<string>();
      if (Array.isArray(altUnits)) {
        for (const alt of altUnits) {
          if (!alt?.unitId || alt.unitId === baseUnitId || seenAltIds.has(alt.unitId)) continue;
          const factorMilli = toMilli(alt.baseFactor);
          const altPriceCents = toCents(alt.sellingPrice);
          if (factorMilli <= 0 || altPriceCents < 0) {
            return res.status(422).json({ error: 'Unit conversion factor must be positive and price non-negative.' });
          }
          seenAltIds.add(alt.unitId);
          cleanAlts.push({
            unitId: alt.unitId,
            baseFactor: fromMilli(factorMilli),
            sellingPrice: fromCents(altPriceCents),
            barcode: alt.barcode?.trim() || null,
            isDefaultPurchaseUnit: Boolean(alt.isDefaultPurchaseUnit),
          });
        }
      }

      const resolvedDefaultSaleUnitId =
        typeof defaultSaleUnitId === 'string' &&
        (defaultSaleUnitId === baseUnitId || cleanAlts.some((a) => a.unitId === defaultSaleUnitId))
          ? defaultSaleUnitId
          : baseUnitId;

      const created = await db.transaction(async (tx) => {
        const [prod] = await tx
          .insert(products)
          .values({
            tenantId,
            sku: sku.trim().toUpperCase(),
            barcode: barcode?.trim() || null,
            name: name.trim(),
            description: description?.trim() || null,
            categoryId: categoryId || null,
            baseUnitId,
            purchaseCost: fromCents(costCents),
            sellingPrice: fromCents(priceCents),
            taxable: Boolean(taxable),
            allowDecimalQuantity: allowDecimals,
            reorderThreshold: fromMilli(reorderMilli),
            imageUrl: safeImageUrl,
          })
          .returning();

        // Insert base unit entry in product_units
        await tx.insert(productUnits).values({
          tenantId,
          productId: prod.id,
          unitId: baseUnitId,
          baseFactor: '1.000',
          sellingPrice: fromCents(priceCents),
          barcode: barcode?.trim() || null,
          isDefaultSaleUnit: resolvedDefaultSaleUnitId === baseUnitId,
          isDefaultPurchaseUnit: true,
        });

        // Insert configured alternative units (e.g. 1 roll = 100 metres)
        for (const alt of cleanAlts) {
          await tx.insert(productUnits).values({
            tenantId,
            productId: prod.id,
            unitId: alt.unitId,
            baseFactor: alt.baseFactor,
            sellingPrice: alt.sellingPrice,
            barcode: alt.barcode,
            isDefaultSaleUnit: resolvedDefaultSaleUnitId === alt.unitId,
            isDefaultPurchaseUnit: alt.isDefaultPurchaseUnit,
          });
        }

        // Initialize inventory_balances for all tenant branches
        const tenantBranches = await tx
          .select()
          .from(branches)
          .where(eq(branches.tenantId, tenantId));

        for (const br of tenantBranches) {
          const openItem = Array.isArray(openingStock)
            ? openingStock.find((o: { branchId: string; quantity: string | number }) => o.branchId === br.id)
            : null;
          const openMilli = openItem ? Math.max(0, toMilli(openItem.quantity)) : 0;

          await tx.insert(inventoryBalances).values({
            tenantId,
            branchId: br.id,
            productId: prod.id,
            quantity: fromMilli(openMilli),
          });

          if (openMilli > 0) {
            await tx.insert(stockMovements).values({
              tenantId,
              branchId: br.id,
              productId: prod.id,
              quantityDelta: fromMilli(openMilli),
              balanceAfter: fromMilli(openMilli),
              movementType: 'opening',
              sourceType: 'product_creation',
              sourceId: prod.id,
              reason: 'Initial opening stock on product setup',
              actorUserId: req.dbUser!.id,
            });
          }
        }

        await tx.insert(auditLogs).values({
          tenantId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'PRODUCT_CREATED',
          entityType: 'product',
          entityId: prod.id,
          summary: {
            sku: prod.sku,
            name: prod.name,
            sellingPrice: prod.sellingPrice,
            allowDecimalQuantity: prod.allowDecimalQuantity,
          },
        });

        return prod;
      });

      res.status(201).json({ data: created });
    } catch (err: unknown) {
      if ((err as Error)?.message === 'INVALID_UNIT_CONVERSION') {
        return res.status(422).json({ error: 'Unit conversion factor must be positive and price non-negative.' });
      }
      const pgError = err as { code?: string; cause?: { code?: string } };
      if (pgError.code === '23505' || pgError.cause?.code === '23505') {
        return res.status(409).json({ error: 'A product with this SKU already exists in this business.' });
      }
      console.error('Error creating product:', err);
      res.status(500).json({ error: 'Failed to create product.' });
    }
  }
);

// PATCH /api/v1/products/:id
catalogueAndInventoryRouter.patch(
  '/products/:id',
  requireAuth,
  requireTenantContext,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const productId = req.params.id;
      const [existing] = await db
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.tenantId, tenantId)));

      if (!existing) {
        return res.status(404).json({ error: 'Product not found.' });
      }

      const {
        name,
        barcode,
        description,
        categoryId,
        baseUnitId,
        defaultSaleUnitId,
        stockConversionFactor,
        purchaseCost,
        sellingPrice,
        taxable,
        allowDecimalQuantity,
        reorderThreshold,
        imageUrl,
        isArchived,
        altUnits,
      } = req.body;

      const nextAllowDecimal =
        typeof allowDecimalQuantity === 'boolean' ? allowDecimalQuantity : existing.allowDecimalQuantity;

      if (reorderThreshold !== undefined) {
        const nextReorderMilli = toMilli(reorderThreshold);
        if (nextReorderMilli < 0) {
          return res.status(422).json({ error: 'Reorder threshold cannot be negative.' });
        }
        if (!nextAllowDecimal && !isWholeMilli(nextReorderMilli)) {
          return res.status(422).json({
            error: `"${name?.trim() || existing.name}" does not allow decimal quantities. Reorder threshold must be a whole number.`,
          });
        }
      }

      const nextBaseUnitId =
        typeof baseUnitId === 'string' && baseUnitId.trim() ? baseUnitId.trim() : existing.baseUnitId;

      const tenantUnits = await db
        .select({ id: unitsOfMeasure.id, code: unitsOfMeasure.code })
        .from(unitsOfMeasure)
        .where(eq(unitsOfMeasure.tenantId, tenantId));
      const validUnitMap = new Map(tenantUnits.map((u) => [u.id, u.code]));

      if (!validUnitMap.has(nextBaseUnitId)) {
        return res.status(400).json({ error: 'Selected base unit was not found in this business.' });
      }

      const cleanAlts: Array<{
        unitId: string;
        baseFactor: string;
        sellingPrice: string;
        barcode: string | null;
        isDefaultPurchaseUnit: boolean;
      }> = [];

      if (Array.isArray(altUnits)) {
        const seenAltIds = new Set<string>();
        for (const alt of altUnits) {
          if (!alt?.unitId || alt.unitId === nextBaseUnitId || seenAltIds.has(alt.unitId)) continue;
          if (!validUnitMap.has(alt.unitId)) {
            return res.status(400).json({ error: 'One or more alternative units do not exist in this business.' });
          }
          const factorMilli = toMilli(alt.baseFactor);
          const altPriceCents = toCents(alt.sellingPrice);
          if (factorMilli <= 0 || altPriceCents < 0) {
            return res.status(422).json({
              error: 'Unit conversion factor must be greater than 0 and selling price cannot be negative.',
            });
          }
          seenAltIds.add(alt.unitId);
          cleanAlts.push({
            unitId: alt.unitId,
            baseFactor: fromMilli(factorMilli),
            sellingPrice: fromCents(altPriceCents),
            barcode: alt.barcode?.trim() || null,
            isDefaultPurchaseUnit: Boolean(alt.isDefaultPurchaseUnit),
          });
        }
      }

      const conversionMilli =
        nextBaseUnitId !== existing.baseUnitId && stockConversionFactor !== undefined && stockConversionFactor !== null && stockConversionFactor !== ''
          ? toMilli(stockConversionFactor)
          : 0;

      if (
        nextBaseUnitId !== existing.baseUnitId &&
        stockConversionFactor !== undefined &&
        stockConversionFactor !== null &&
        stockConversionFactor !== '' &&
        conversionMilli <= 0
      ) {
        return res.status(422).json({ error: 'Stock conversion multiplier must be greater than 0.' });
      }

      const updated = await db.transaction(async (tx) => {
        const nextPrice = sellingPrice !== undefined ? fromCents(toCents(sellingPrice)) : existing.sellingPrice;
        const nextBarcode = barcode !== undefined ? barcode?.trim() || null : existing.barcode;
        const nextImageUrl = imageUrl !== undefined ? sanitizeImageUrl(imageUrl) : existing.imageUrl;
        const [prod] = await tx
          .update(products)
          .set({
            name: name?.trim() || existing.name,
            barcode: nextBarcode,
            description: description !== undefined ? description?.trim() || null : existing.description,
            categoryId: categoryId !== undefined ? categoryId || null : existing.categoryId,
            baseUnitId: nextBaseUnitId,
            purchaseCost: purchaseCost !== undefined ? fromCents(toCents(purchaseCost)) : existing.purchaseCost,
            sellingPrice: nextPrice,
            taxable: typeof taxable === 'boolean' ? taxable : existing.taxable,
            allowDecimalQuantity: nextAllowDecimal,
            reorderThreshold:
              reorderThreshold !== undefined ? fromMilli(toMilli(reorderThreshold)) : existing.reorderThreshold,
            imageUrl: nextImageUrl,
            isArchived: typeof isArchived === 'boolean' ? isArchived : existing.isArchived,
          })
          .where(and(eq(products.id, productId), eq(products.tenantId, tenantId)))
          .returning();

        let resolvedDefaultSaleUnitId = nextBaseUnitId;
        if (typeof defaultSaleUnitId === 'string' && defaultSaleUnitId.trim()) {
          if (
            defaultSaleUnitId === nextBaseUnitId ||
            (Array.isArray(altUnits) && cleanAlts.some((a) => a.unitId === defaultSaleUnitId))
          ) {
            resolvedDefaultSaleUnitId = defaultSaleUnitId;
          }
        } else if (!Array.isArray(altUnits)) {
          const existingDefault = await tx
            .select({ unitId: productUnits.unitId })
            .from(productUnits)
            .where(
              and(
                eq(productUnits.tenantId, tenantId),
                eq(productUnits.productId, productId),
                eq(productUnits.isDefaultSaleUnit, true)
              )
            )
            .limit(1);
          if (existingDefault[0]?.unitId && existingDefault[0].unitId !== existing.baseUnitId) {
            resolvedDefaultSaleUnitId = existingDefault[0].unitId;
          }
        }

        if (Array.isArray(altUnits)) {
          const keepUnitIds = [nextBaseUnitId, ...cleanAlts.map((a) => a.unitId)];
          await tx
            .delete(productUnits)
            .where(
              and(
                eq(productUnits.tenantId, tenantId),
                eq(productUnits.productId, productId),
                notInArray(productUnits.unitId, keepUnitIds)
              )
            );
        } else if (nextBaseUnitId !== existing.baseUnitId) {
          await tx
            .delete(productUnits)
            .where(
              and(
                eq(productUnits.tenantId, tenantId),
                eq(productUnits.productId, productId),
                eq(productUnits.unitId, existing.baseUnitId)
              )
            );
        }

        // Upsert base unit entry
        await tx
          .insert(productUnits)
          .values({
            tenantId,
            productId,
            unitId: nextBaseUnitId,
            baseFactor: '1.000',
            sellingPrice: nextPrice,
            barcode: nextBarcode,
            isDefaultSaleUnit: resolvedDefaultSaleUnitId === nextBaseUnitId,
            isDefaultPurchaseUnit: true,
          })
          .onConflictDoUpdate({
            target: [productUnits.productId, productUnits.unitId],
            set: {
              baseFactor: '1.000',
              sellingPrice: nextPrice,
              barcode: nextBarcode,
              isDefaultSaleUnit: resolvedDefaultSaleUnitId === nextBaseUnitId,
              isDefaultPurchaseUnit: true,
            },
          });

        if (Array.isArray(altUnits)) {
          for (const alt of cleanAlts) {
            await tx
              .insert(productUnits)
              .values({
                tenantId,
                productId,
                unitId: alt.unitId,
                baseFactor: alt.baseFactor,
                sellingPrice: alt.sellingPrice,
                barcode: alt.barcode,
                isDefaultSaleUnit: resolvedDefaultSaleUnitId === alt.unitId,
                isDefaultPurchaseUnit: alt.isDefaultPurchaseUnit,
              })
              .onConflictDoUpdate({
                target: [productUnits.productId, productUnits.unitId],
                set: {
                  baseFactor: alt.baseFactor,
                  sellingPrice: alt.sellingPrice,
                  barcode: alt.barcode,
                  isDefaultSaleUnit: resolvedDefaultSaleUnitId === alt.unitId,
                  isDefaultPurchaseUnit: alt.isDefaultPurchaseUnit,
                },
              });
          }
        }

        // Optionally scale existing branch stock balances when switching base stock unit
        if (nextBaseUnitId !== existing.baseUnitId && conversionMilli > 0 && conversionMilli !== 1000) {
          const bals = await tx
            .select()
            .from(inventoryBalances)
            .where(and(eq(inventoryBalances.tenantId, tenantId), eq(inventoryBalances.productId, productId)))
            .for('update');

          const prevCode = validUnitMap.get(existing.baseUnitId) || 'OLD';
          const nextCode = validUnitMap.get(nextBaseUnitId) || 'NEW';

          for (const bal of bals) {
            const currentMilli = toMilli(bal.quantity);
            if (currentMilli === 0) continue;
            const convertedMilli = multiplyQtyByFactor(currentMilli, conversionMilli);
            const deltaMilli = convertedMilli - currentMilli;
            if (deltaMilli === 0) continue;

            await tx
              .update(inventoryBalances)
              .set({
                quantity: fromMilli(convertedMilli),
                updatedAt: new Date(),
              })
              .where(eq(inventoryBalances.id, bal.id));

            await tx.insert(stockMovements).values({
              tenantId,
              branchId: bal.branchId,
              productId,
              quantityDelta: fromMilli(deltaMilli),
              balanceAfter: fromMilli(convertedMilli),
              movementType: 'adjustment',
              sourceType: 'unit_conversion',
              sourceId: prod.id,
              reason: `Base unit changed ${prevCode} → ${nextCode} (×${fromMilli(conversionMilli)})`,
              actorUserId: req.dbUser!.id,
            });
          }
        }

        await tx.insert(auditLogs).values({
          tenantId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'PRODUCT_UPDATED',
          entityType: 'product',
          entityId: prod.id,
          summary: {
            sku: prod.sku,
            previousName: existing.name,
            newName: prod.name,
            previousBaseUnitId: existing.baseUnitId,
            newBaseUnitId: prod.baseUnitId,
            previousCost: existing.purchaseCost,
            newCost: prod.purchaseCost,
            previousPrice: existing.sellingPrice,
            newPrice: prod.sellingPrice,
            allowDecimalQuantity: prod.allowDecimalQuantity,
            isArchived: prod.isArchived,
          },
        });

        return prod;
      });

      res.json({ data: updated });
    } catch (err) {
      console.error('Error updating product:', err);
      res.status(500).json({ error: 'Failed to update product.' });
    }
  }
);

// POST /api/v1/products/:id/opening-stock - Set or update per-branch opening stock quantities
catalogueAndInventoryRouter.post(
  '/products/:id/opening-stock',
  requireAuth,
  requireTenantContext,
  async (req: AuthRequest, res) => {
    try {
      const perms = req.permissions || [];
      if (!perms.includes('products:manage') && !perms.includes('inventory:adjust')) {
        return res.status(403).json({ error: 'Insufficient permission to edit opening stock.' });
      }

      const tenantId = req.tenant!.id;
      const productId = req.params.id;
      const { entries, mode = 'set', reason } = req.body || {};

      if (mode !== 'adjust' && mode !== 'set') {
        return res.status(400).json({ error: 'Invalid stock update mode.' });
      }

      if (!Array.isArray(entries) || entries.length === 0) {
        return res.status(400).json({ error: 'At least one branch stock entry is required.' });
      }
      if (!req.branchAccessAll && entries.some((entry: { branchId?: string }) =>
        typeof entry.branchId !== 'string' || !canAccessBranch(req, entry.branchId)
      )) {
        return res.status(403).json({ error: 'Opening stock can only be changed for your assigned branches.' });
      }

      const [prod] = await db
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.tenantId, tenantId)));

      if (!prod) {
        return res.status(404).json({ error: 'Product not found.' });
      }

      const customReason = typeof reason === 'string' && reason.trim() ? reason.trim() : null;

      const result = await db.transaction(async (tx) => {
        const tenantBranches = await tx
          .select()
          .from(branches)
          .where(eq(branches.tenantId, tenantId));
        const validBranchMap = new Map(tenantBranches.map((b) => [b.id, b]));
        const changes: Array<{
          branchCode: string;
          previousQty: string;
          deltaQty: string;
          newQty: string;
        }> = [];

        for (const entry of entries) {
          const branchId = String(entry.branchId || '').trim();
          const br = validBranchMap.get(branchId);
          if (!br) {
            throw new Error('BRANCH_NOT_FOUND');
          }

          const rawQty = entry.quantity ?? 0;
          if (!Number.isFinite(Number(rawQty))) {
            throw new Error('INVALID_QUANTITY');
          }

          await tx
            .insert(inventoryBalances)
            .values({ tenantId, branchId, productId, quantity: '0.00' })
            .onConflictDoNothing({
              target: [inventoryBalances.tenantId, inventoryBalances.branchId, inventoryBalances.productId],
            });

          const [bal] = await tx
            .select()
            .from(inventoryBalances)
            .where(and(
              eq(inventoryBalances.tenantId, tenantId),
              eq(inventoryBalances.branchId, branchId),
              eq(inventoryBalances.productId, productId),
            ))
            .for('update');

          if (!bal) throw new Error('INVENTORY_BALANCE_NOT_FOUND');
          const currentMilli = toMilli(bal.quantity);
          const inputMilli = toMilli(rawQty);
          if (!prod.allowDecimalQuantity && !isWholeMilli(inputMilli)) {
            throw new Error('DECIMAL_QTY_DISALLOWED');
          }
          const deltaMilli = mode === 'adjust' ? inputMilli : inputMilli - currentMilli;
          const targetMilli = mode === 'adjust' ? currentMilli + deltaMilli : inputMilli;

          if (!req.tenant!.allowNegativeStock && targetMilli < 0) {
            throw new Error('NEGATIVE_STOCK_DISALLOWED');
          }

          if (deltaMilli !== 0) {
            await tx
              .update(inventoryBalances)
              .set({
                quantity: fromMilli(targetMilli),
                updatedAt: new Date(),
              })
              .where(eq(inventoryBalances.id, bal.id));
          }

          if (deltaMilli !== 0) {
            const [existingMov] = await tx
              .select({ id: stockMovements.id })
              .from(stockMovements)
              .where(
                and(
                  eq(stockMovements.tenantId, tenantId),
                  eq(stockMovements.branchId, branchId),
                  eq(stockMovements.productId, productId)
                )
              )
              .limit(1);

            const movementType =
              mode === 'adjust'
                ? existingMov
                  ? 'adjustment'
                  : 'opening'
                : existingMov
                  ? 'stock_count'
                  : 'opening';
            const sourceType =
              mode === 'adjust'
                ? existingMov
                  ? 'stock_adjustment'
                  : 'opening_stock'
                : existingMov
                  ? 'opening_stock_edit'
                  : 'opening_stock';
            const defaultReason =
              mode === 'adjust'
                ? existingMov
                  ? `Stock adjusted (${deltaMilli > 0 ? '+' : ''}${fromMilli(deltaMilli)}) from Products`
                  : 'Initial opening stock set'
                : existingMov
                  ? 'Opening / stock quantity updated from Products'
                  : 'Initial opening stock set';

            await tx.insert(stockMovements).values({
              tenantId,
              branchId,
              productId,
              quantityDelta: fromMilli(deltaMilli),
              balanceAfter: fromMilli(targetMilli),
              movementType,
              sourceType,
              sourceId: prod.id,
              reason: customReason || defaultReason,
              actorUserId: req.dbUser!.id,
            });

            changes.push({
              branchCode: br.code,
              previousQty: fromMilli(currentMilli),
              deltaQty: fromMilli(deltaMilli),
              newQty: fromMilli(targetMilli),
            });
          }
        }

        if (changes.length > 0) {
          await tx.insert(auditLogs).values({
            tenantId,
            actorUserId: req.dbUser!.id,
            actorEmail: req.dbUser!.email,
            action: mode === 'adjust' ? 'PRODUCT_STOCK_ADJUSTED' : 'PRODUCT_OPENING_STOCK_UPDATED',
            entityType: 'product',
            entityId: prod.id,
            summary: {
              sku: prod.sku,
              mode,
              reason: customReason,
              changes,
            },
          });
        }

        return { updatedCount: changes.length, changes };
      });

      res.json({ data: result });
    } catch (err: unknown) {
      const msg = (err as Error)?.message;
      if (msg === 'BRANCH_NOT_FOUND') {
        return res.status(404).json({ error: 'Selected branch was not found in this business.' });
      }
      if (msg === 'INVALID_QUANTITY') {
        return res.status(422).json({ error: 'Enter a valid numeric stock quantity.' });
      }
      if (msg === 'DECIMAL_QTY_DISALLOWED') {
        return res.status(422).json({
          error: 'This product does not allow decimal quantities. Enter a whole number.',
        });
      }
      if (msg === 'NEGATIVE_STOCK_DISALLOWED') {
        return res.status(409).json({ error: 'Stock cannot go below zero under current business policy.' });
      }
      console.error('Error updating opening stock:', err);
      res.status(500).json({ error: 'Failed to update opening stock.' });
    }
  }
);

// POST /api/v1/products/import/parse - Parse PDF, Excel (.xlsx/.xls), or CSV into preview rows
catalogueAndInventoryRouter.post(
  '/products/import/parse',
  requireAuth,
  requireTenantContext,
  requirePermission('products:manage'),
  handleImportUpload,
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      if (!req.file || !req.file.buffer) {
        return res.status(400).json({ error: 'Please select a PDF, Excel, or CSV file to import.' });
      }

      const parsed = await parseProductFile(
        req.file.buffer,
        req.file.originalname,
        req.file.mimetype
      );

      if (parsed.rows.length === 0) {
        return res.status(422).json({
          error: 'No product rows were found in the uploaded file. Check the file format or column headers.',
        });
      }

      const existingProds = await db
        .select({ id: products.id, sku: products.sku })
        .from(products)
        .where(eq(products.tenantId, tenantId));

      const existingSkuMap = new Map(existingProds.map((p) => [p.sku.toUpperCase(), p.id]));

      let existingMatches = 0;
      const items = parsed.rows.map((row, idx) => {
        const existingId = existingSkuMap.get(row.sku.toUpperCase()) || null;
        if (existingId) existingMatches += 1;
        return {
          rowId: `imp-${idx + 1}-${Date.now()}`,
          selected: true,
          sku: row.sku,
          barcode: row.barcode,
          name: row.name,
          description: row.description,
          category: row.category,
          baseUnitCode: row.baseUnitCode,
          baseUnitName: row.baseUnitName,
          purchaseCost: row.purchaseCost.toFixed(2),
          sellingPrice: row.sellingPrice.toFixed(2),
          reorderThreshold: String(row.reorderThreshold),
          openingStock: String(row.openingStock),
          taxable: row.taxable,
          altUnitCode: row.altUnitCode,
          altUnitFactor: row.altUnitFactor > 0 ? String(row.altUnitFactor) : '',
          altUnitPrice: row.altUnitPrice > 0 ? row.altUnitPrice.toFixed(2) : '',
          skuAutoGenerated: row.skuAutoGenerated,
          existsInCatalogue: Boolean(existingId),
          existingProductId: existingId,
          warnings: row.warnings,
        };
      });

      res.json({
        data: {
          fileName: req.file.originalname,
          fileType: parsed.fileType,
          parserUsed: parsed.parserUsed,
          totalExtracted: items.length,
          existingMatches,
          items,
        },
      });
    } catch (err: unknown) {
      const msg = (err as Error)?.message || 'Failed to parse product file.';
      console.error('Error parsing product import file:', err);
      const status = msg.includes('GEMINI_API_KEY') || msg.includes('detect columns') ? 422 : 500;
      res.status(status).json({ error: msg });
    }
  }
);

// POST /api/v1/products/import/commit - Persist reviewed imported products in one transaction
catalogueAndInventoryRouter.post(
  '/products/import/commit',
  requireAuth,
  requireTenantContext,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const { items, branchId, conflictMode = 'skip', fileName = 'imported_file' } = req.body;

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'No products selected for import.' });
      }
      if (items.length > 1000) {
        return res.status(422).json({ error: 'Maximum 1,000 products per import batch.' });
      }

      if (branchId) {
        const validBranch = await verifyBranchBelongsToTenant(tenantId, branchId);
        if (!validBranch) {
          return res.status(404).json({ error: 'Selected opening stock branch not found.' });
        }
        if (!canAccessBranch(req, branchId)) {
          return res.status(403).json({ error: 'You are not assigned to the selected opening stock branch.' });
        }
      }

      const mode = conflictMode === 'update' ? 'update' : 'skip';

      const result = await db.transaction(async (tx) => {
        const existingCats = await tx.select().from(categories).where(eq(categories.tenantId, tenantId));
        const catByName = new Map(existingCats.map((c) => [c.name.trim().toLowerCase(), c]));

        const existingUnits = await tx.select().from(unitsOfMeasure).where(eq(unitsOfMeasure.tenantId, tenantId));
        const unitByCode = new Map(existingUnits.map((u) => [u.code.trim().toUpperCase(), u]));

        const existingProds = await tx.select().from(products).where(eq(products.tenantId, tenantId));
        const prodBySku = new Map(existingProds.map((p) => [p.sku.trim().toUpperCase(), p]));

        const tenantBranches = await tx.select().from(branches).where(eq(branches.tenantId, tenantId));
        const targetBranchId = branchId || (
          req.branchAccessAll ? tenantBranches[0]?.id : req.branchIds?.[0]
        ) || null;

        let createdCount = 0;
        let updatedCount = 0;
        let skippedCount = 0;
        let categoriesCreated = 0;
        let unitsCreated = 0;
        const batchSeenSkus = new Set<string>();

        const ensureCategory = async (rawName: string): Promise<string | null> => {
          const clean = rawName.trim();
          if (!clean) return null;
          const key = clean.toLowerCase();
          const found = catByName.get(key);
          if (found) return found.id;
          const [createdCat] = await tx
            .insert(categories)
            .values({ tenantId, name: clean })
            .returning();
          catByName.set(key, createdCat);
          categoriesCreated += 1;
          return createdCat.id;
        };

        const ensureUnit = async (rawCode: string, rawName?: string): Promise<string> => {
          const sanitized = (rawCode || 'PCS').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
          const cleanCode = sanitized && /[A-Z]/.test(sanitized) ? sanitized : 'PCS';
          const found = unitByCode.get(cleanCode);
          if (found) return found.id;
          const [createdUnit] = await tx
            .insert(unitsOfMeasure)
            .values({
              tenantId,
              code: cleanCode,
              name: (rawName && /[A-Za-z]/.test(rawName) ? rawName : cleanCode).trim(),
              precision: ['M', 'MTR', 'KG', 'L', 'LTR', 'FT'].includes(cleanCode) ? 2 : 0,
            })
            .returning();
          unitByCode.set(cleanCode, createdUnit);
          unitsCreated += 1;
          return createdUnit.id;
        };

        for (const raw of items) {
          const sku = String(raw.sku || '')
            .trim()
            .toUpperCase();
          const name = String(raw.name || '').trim();
          if (!sku || !name) {
            skippedCount += 1;
            continue;
          }
          if (batchSeenSkus.has(sku)) {
            skippedCount += 1;
            continue;
          }
          batchSeenSkus.add(sku);

          const costCents = Math.max(0, toCents(raw.purchaseCost ?? 0));
          const priceCents = Math.max(0, toCents(raw.sellingPrice ?? 0));
          const reorderMilli = Math.max(0, toMilli(raw.reorderThreshold ?? 10));
          const openMilli = Math.max(0, toMilli(raw.openingStock ?? 0));

          const categoryId = await ensureCategory(String(raw.category || ''));
          const baseUnitId = await ensureUnit(String(raw.baseUnitCode || 'PCS'), String(raw.baseUnitName || ''));
          const existing = prodBySku.get(sku);
          const allowDecimals =
            typeof raw.allowDecimalQuantity === 'boolean'
              ? raw.allowDecimalQuantity
              : existing
                ? existing.allowDecimalQuantity
                : true;

          if (
            !allowDecimals &&
            (!isWholeMilli(reorderMilli) || (openMilli > 0 && !isWholeMilli(openMilli)))
          ) {
            throw new Error(`DECIMAL_QTY_DISALLOWED:${name}`);
          }

          const altCode = String(raw.altUnitCode || '').trim().toUpperCase();
          const altFactorMilli = toMilli(raw.altUnitFactor ?? 0);
          const altPriceCents = Math.max(0, toCents(raw.altUnitPrice ?? 0));

          if (existing) {
            if (mode === 'skip') {
              skippedCount += 1;
              continue;
            }

            await tx
              .update(products)
              .set({
                name,
                barcode: raw.barcode ? String(raw.barcode).trim() : existing.barcode,
                description: raw.description ? String(raw.description).trim() : existing.description,
                categoryId: categoryId ?? existing.categoryId,
                purchaseCost: fromCents(costCents),
                sellingPrice: fromCents(priceCents),
                reorderThreshold: fromMilli(reorderMilli),
                taxable: typeof raw.taxable === 'boolean' ? raw.taxable : existing.taxable,
                allowDecimalQuantity: allowDecimals,
              })
              .where(and(eq(products.id, existing.id), eq(products.tenantId, tenantId)));

            await tx
              .update(productUnits)
              .set({ sellingPrice: fromCents(priceCents) })
              .where(
                and(
                  eq(productUnits.tenantId, tenantId),
                  eq(productUnits.productId, existing.id),
                  eq(productUnits.unitId, existing.baseUnitId)
                )
              );

            if (altCode && altFactorMilli > 0) {
              const altUnitId = await ensureUnit(altCode);
              if (altUnitId !== existing.baseUnitId) {
                await tx
                  .insert(productUnits)
                  .values({
                    tenantId,
                    productId: existing.id,
                    unitId: altUnitId,
                    baseFactor: fromMilli(altFactorMilli),
                    sellingPrice: fromCents(altPriceCents),
                  })
                  .onConflictDoUpdate({
                    target: [productUnits.productId, productUnits.unitId],
                    set: {
                      baseFactor: fromMilli(altFactorMilli),
                      sellingPrice: fromCents(altPriceCents),
                    },
                  });
              }
            }

            await tx.insert(auditLogs).values({
              tenantId,
              branchId: targetBranchId,
              actorUserId: req.dbUser!.id,
              actorEmail: req.dbUser!.email,
              action: 'PRODUCT_UPDATED',
              entityType: 'product',
              entityId: existing.id,
              summary: {
                sku,
                previousCost: existing.purchaseCost,
                newCost: fromCents(costCents),
                previousPrice: existing.sellingPrice,
                newPrice: fromCents(priceCents),
                via: 'file_import',
                fileName: String(fileName),
              },
            });

            updatedCount += 1;
            continue;
          }

          const [createdProd] = await tx
            .insert(products)
            .values({
              tenantId,
              sku,
              barcode: raw.barcode ? String(raw.barcode).trim() : null,
              name,
              description: raw.description ? String(raw.description).trim() : null,
              categoryId,
              baseUnitId,
              purchaseCost: fromCents(costCents),
              sellingPrice: fromCents(priceCents),
              taxable: typeof raw.taxable === 'boolean' ? raw.taxable : true,
              allowDecimalQuantity: allowDecimals,
              reorderThreshold: fromMilli(reorderMilli),
            })
            .returning();

          prodBySku.set(sku, createdProd);

          await tx.insert(productUnits).values({
            tenantId,
            productId: createdProd.id,
            unitId: baseUnitId,
            baseFactor: '1.000',
            sellingPrice: fromCents(priceCents),
            barcode: raw.barcode ? String(raw.barcode).trim() : null,
            isDefaultSaleUnit: true,
            isDefaultPurchaseUnit: true,
          });

          if (altCode && altFactorMilli > 0) {
            const altUnitId = await ensureUnit(altCode);
            if (altUnitId !== baseUnitId) {
              await tx.insert(productUnits).values({
                tenantId,
                productId: createdProd.id,
                unitId: altUnitId,
                baseFactor: fromMilli(altFactorMilli),
                sellingPrice: fromCents(altPriceCents),
                isDefaultSaleUnit: false,
                isDefaultPurchaseUnit: false,
              });
            }
          }

          for (const br of tenantBranches) {
            const branchOpenMilli = targetBranchId && br.id === targetBranchId ? openMilli : 0;
            await tx.insert(inventoryBalances).values({
              tenantId,
              branchId: br.id,
              productId: createdProd.id,
              quantity: fromMilli(branchOpenMilli),
            });

            if (branchOpenMilli > 0) {
              await tx.insert(stockMovements).values({
                tenantId,
                branchId: br.id,
                productId: createdProd.id,
                quantityDelta: fromMilli(branchOpenMilli),
                balanceAfter: fromMilli(branchOpenMilli),
                movementType: 'opening',
                sourceType: 'bulk_import',
                sourceId: createdProd.id,
                reason: `Opening stock from file import (${String(fileName)})`,
                actorUserId: req.dbUser!.id,
              });
            }
          }

          await tx.insert(auditLogs).values({
            tenantId,
            branchId: targetBranchId,
            actorUserId: req.dbUser!.id,
            actorEmail: req.dbUser!.email,
            action: 'PRODUCT_CREATED',
            entityType: 'product',
            entityId: createdProd.id,
            summary: {
              sku: createdProd.sku,
              name: createdProd.name,
              purchaseCost: createdProd.purchaseCost,
              sellingPrice: createdProd.sellingPrice,
              via: 'file_import',
              fileName: String(fileName),
            },
          });

          createdCount += 1;
        }

        await tx.insert(auditLogs).values({
          tenantId,
          branchId: targetBranchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'PRODUCTS_BULK_IMPORTED',
          entityType: 'product',
          entityId: tenantId,
          summary: {
            fileName: String(fileName),
            conflictMode: mode,
            createdCount,
            updatedCount,
            skippedCount,
            categoriesCreated,
            unitsCreated,
          },
        });

        return {
          createdCount,
          updatedCount,
          skippedCount,
          categoriesCreated,
          unitsCreated,
        };
      });

      res.status(201).json({ data: result });
    } catch (err: unknown) {
      const msg = (err as Error)?.message || '';
      if (msg.startsWith('DECIMAL_QTY_DISALLOWED:')) {
        return res.status(422).json({
          error: `"${msg.split(':')[1]}" does not allow decimal quantities. Opening stock and reorder threshold must be whole numbers.`,
        });
      }
      console.error('Error committing imported products:', err);
      res.status(500).json({ error: 'Failed to import products.' });
    }
  }
);

// GET /api/v1/products/:id/history - Complete per-product lifecycle history
catalogueAndInventoryRouter.get(
  '/products/:id/history',
  requireAuth,
  requireTenantContext,
  requirePermission('inventory:view'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const productId = req.params.id;
      const branchId = (req.query.branchId as string)?.trim() || '';
      if (branchId && !canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }

      const [prod] = await db
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.tenantId, tenantId)));

      if (!prod) {
        return res.status(404).json({ error: 'Product not found.' });
      }

      const [cat] = prod.categoryId
        ? await db.select().from(categories).where(eq(categories.id, prod.categoryId))
        : [];
      const [baseUom] = await db
        .select()
        .from(unitsOfMeasure)
        .where(eq(unitsOfMeasure.id, prod.baseUnitId));

      const branchRows = await db
        .select()
        .from(branches)
        .where(eq(branches.tenantId, tenantId));
      const branchMap = new Map(branchRows.map((b) => [b.id, b]));

      const uomRows = await db
        .select()
        .from(unitsOfMeasure)
        .where(eq(unitsOfMeasure.tenantId, tenantId));
      const uomMap = new Map(uomRows.map((u) => [u.id, u]));

      // Branch balances
      const balConditions = [
        eq(inventoryBalances.tenantId, tenantId),
        eq(inventoryBalances.productId, productId),
      ];
      if (branchId) balConditions.push(eq(inventoryBalances.branchId, branchId));
      else if (!req.branchAccessAll) balConditions.push(inArray(inventoryBalances.branchId, req.branchIds || []));
      const balRows = await db.select().from(inventoryBalances).where(and(...balConditions));

      const formattedBalances = balRows.map((b) => {
        const br = branchMap.get(b.branchId);
        return {
          branchId: b.branchId,
          branchCode: br?.code || '-',
          branchName: br?.name || 'Unknown Branch',
          quantity: b.quantity,
          damagedQuantity: b.damagedQuantity,
          inTransitQuantity: b.inTransitQuantity,
          updatedAt: b.updatedAt.toISOString(),
        };
      });

      // Stock movements (full ledger for this product)
      const movConditions = [
        eq(stockMovements.tenantId, tenantId),
        eq(stockMovements.productId, productId),
      ];
      if (branchId) movConditions.push(eq(stockMovements.branchId, branchId));
      else if (!req.branchAccessAll) movConditions.push(inArray(stockMovements.branchId, req.branchIds || []));

      const movRows = await db
        .select({
          id: stockMovements.id,
          branchId: stockMovements.branchId,
          quantityDelta: stockMovements.quantityDelta,
          balanceAfter: stockMovements.balanceAfter,
          movementType: stockMovements.movementType,
          sourceType: stockMovements.sourceType,
          sourceId: stockMovements.sourceId,
          reason: stockMovements.reason,
          actorEmail: users.email,
          createdAt: stockMovements.createdAt,
        })
        .from(stockMovements)
        .leftJoin(users, eq(stockMovements.actorUserId, users.id))
        .where(and(...movConditions))
        .orderBy(desc(stockMovements.createdAt))
        .limit(500);

      // Sales history for this product
      const saleConditions = [
        eq(saleItems.tenantId, tenantId),
        eq(saleItems.productId, productId),
      ];
      if (branchId) saleConditions.push(eq(sales.branchId, branchId));
      else if (!req.branchAccessAll) saleConditions.push(inArray(sales.branchId, req.branchIds || []));

      const saleRows = await db
        .select({
          id: saleItems.id,
          saleId: sales.id,
          receiptNumber: sales.receiptNumber,
          saleStatus: sales.status,
          createdAt: sales.createdAt,
          branchId: sales.branchId,
          customerName: customers.name,
          unitId: saleItems.unitId,
          quantity: saleItems.quantity,
          baseQuantity: saleItems.baseQuantity,
          unitPrice: saleItems.unitPrice,
          costSnapshot: saleItems.costSnapshot,
          discount: saleItems.discount,
          lineTotal: saleItems.lineTotal,
          returnedQty: saleItems.returnedQty,
        })
        .from(saleItems)
        .innerJoin(sales, eq(saleItems.saleId, sales.id))
        .leftJoin(customers, eq(sales.customerId, customers.id))
        .where(and(...saleConditions))
        .orderBy(desc(sales.createdAt))
        .limit(300);

      // Purchase order history for this product
      const poConditions = [
        eq(purchaseOrderItems.tenantId, tenantId),
        eq(purchaseOrderItems.productId, productId),
      ];
      if (branchId) poConditions.push(eq(purchaseOrders.branchId, branchId));
      else if (!req.branchAccessAll) poConditions.push(inArray(purchaseOrders.branchId, req.branchIds || []));

      const poRows = await db
        .select({
          id: purchaseOrderItems.id,
          purchaseOrderId: purchaseOrders.id,
          poNumber: purchaseOrders.poNumber,
          poStatus: purchaseOrders.status,
          createdAt: purchaseOrders.createdAt,
          branchId: purchaseOrders.branchId,
          supplierName: suppliers.name,
          unitId: purchaseOrderItems.unitId,
          orderedQty: purchaseOrderItems.orderedQty,
          receivedQty: purchaseOrderItems.receivedQty,
          unitCost: purchaseOrderItems.unitCost,
          lineTotal: purchaseOrderItems.lineTotal,
        })
        .from(purchaseOrderItems)
        .innerJoin(purchaseOrders, eq(purchaseOrderItems.purchaseOrderId, purchaseOrders.id))
        .innerJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
        .where(and(...poConditions))
        .orderBy(desc(purchaseOrders.createdAt))
        .limit(200);

      // Lookup document reference numbers & Customer/Supplier info for stock movements
      const saleById = new Map(
        saleRows.map((s) => [
          s.saleId,
          { receiptNumber: s.receiptNumber, customerName: s.customerName || 'Walk-In Customer' },
        ])
      );

      const grnRows = await db
        .select({
          id: goodsReceipts.id,
          receiptNo: goodsReceipts.receiptNo,
          poNumber: purchaseOrders.poNumber,
          supplierName: suppliers.name,
        })
        .from(goodsReceipts)
        .innerJoin(purchaseOrders, eq(goodsReceipts.purchaseOrderId, purchaseOrders.id))
        .innerJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
        .where(and(
          eq(goodsReceipts.tenantId, tenantId),
          ...(branchId
            ? [eq(purchaseOrders.branchId, branchId)]
            : req.branchAccessAll
              ? []
              : [inArray(purchaseOrders.branchId, req.branchIds || [])])
        ));
      const grnById = new Map(grnRows.map((g) => [g.id, g]));

      const retRows = await db
        .select({
          id: returns.id,
          returnNumber: returns.returnNumber,
          customerName: customers.name,
        })
        .from(returns)
        .innerJoin(sales, eq(returns.originalSaleId, sales.id))
        .leftJoin(customers, eq(sales.customerId, customers.id))
        .where(and(
          eq(returns.tenantId, tenantId),
          ...(branchId
            ? [eq(returns.branchId, branchId)]
            : req.branchAccessAll
              ? []
              : [inArray(returns.branchId, req.branchIds || [])])
        ));
      const retById = new Map(retRows.map((r) => [r.id, r]));

      const trfRows = await db
        .select()
        .from(stockTransfers)
        .where(and(
          eq(stockTransfers.tenantId, tenantId),
          eq(stockTransfers.productId, productId),
          ...(branchId
            ? [or(eq(stockTransfers.fromBranchId, branchId), eq(stockTransfers.toBranchId, branchId))!]
            : req.branchAccessAll
              ? []
              : [
                  inArray(stockTransfers.fromBranchId, req.branchIds || []),
                  inArray(stockTransfers.toBranchId, req.branchIds || []),
                ])
        ))
        .orderBy(desc(stockTransfers.dispatchedAt))
        .limit(200);
      const trfById = new Map(trfRows.map((t) => [t.id, t]));

      // Audit logs for this product (creation, edits, price updates, adjustments)
      const auditConds = [
        eq(auditLogs.tenantId, tenantId),
        eq(auditLogs.entityId, productId),
      ];
      if (branchId) {
        auditConds.push(or(eq(auditLogs.branchId, branchId), sql`${auditLogs.branchId} IS NULL`)!);
      } else if (!req.branchAccessAll) {
        auditConds.push(or(
          inArray(auditLogs.branchId, req.branchIds || []),
          sql`${auditLogs.branchId} IS NULL`
        )!);
      }

      const auditRows = await db
        .select()
        .from(auditLogs)
        .where(and(...auditConds))
        .orderBy(desc(auditLogs.createdAt))
        .limit(200);

      const movementTypeLabels: Record<string, string> = {
        opening: 'Opening Stock',
        purchase_receipt: 'Purchase',
        sale: 'Sell',
        return_sellable: 'Sell Return',
        return_damaged: 'Sell Return (Damaged)',
        adjustment: 'Stock Adjustment',
        damage: 'Damaged Write-Off',
        stock_count: 'Stock Count',
        transfer_in: 'Stock Transfers (In)',
        transfer_out: 'Stock Transfers (Out)',
      };

      const movements = movRows.map((m) => {
        const br = branchMap.get(m.branchId);
        let referenceNo: string | null = null;
        let counterparty: string | null = null;

        if (m.sourceType === 'sale' && m.sourceId) {
          const saleInfo = saleById.get(m.sourceId);
          referenceNo = saleInfo?.receiptNumber || null;
          counterparty = saleInfo?.customerName || 'Walk-In Customer';
        } else if (m.sourceType === 'goods_receipt' && m.sourceId) {
          const grn = grnById.get(m.sourceId);
          referenceNo = grn?.poNumber || grn?.receiptNo || null;
          counterparty = grn?.supplierName || null;
        } else if (m.sourceType === 'return' && m.sourceId) {
          const ret = retById.get(m.sourceId);
          referenceNo = ret?.returnNumber || null;
          counterparty = ret?.customerName || 'Walk-In Customer';
        } else if (m.sourceType === 'stock_transfer' && m.sourceId) {
          const trf = trfById.get(m.sourceId);
          referenceNo = trf?.transferNo || null;
          if (trf) {
            const fromBr = branchMap.get(trf.fromBranchId);
            const toBr = branchMap.get(trf.toBranchId);
            counterparty =
              m.movementType === 'transfer_in'
                ? `From ${fromBr?.name || fromBr?.code || 'Branch'}`
                : `To ${toBr?.name || toBr?.code || 'Branch'}`;
          }
        } else if (m.movementType === 'opening') {
          referenceNo = 'OPENING';
          counterparty = m.reason || '--';
        } else {
          referenceNo = `SA-${m.id.slice(0, 6).toUpperCase()}`;
          counterparty = m.reason || '--';
        }

        return {
          id: m.id,
          kind: 'movement' as const,
          createdAt: m.createdAt.toISOString(),
          branchId: m.branchId,
          branchName: br?.name || 'Unknown',
          branchCode: br?.code || '-',
          movementType: m.movementType,
          typeLabel: movementTypeLabels[m.movementType] || m.movementType.replace(/_/g, ' '),
          sourceType: m.sourceType,
          sourceId: m.sourceId,
          referenceNo,
          counterparty,
          quantityDelta: m.quantityDelta,
          balanceAfter: m.balanceAfter,
          reason: m.reason,
          actorEmail: m.actorEmail,
        };
      });

      const salesHistory = saleRows.map((s) => {
        const br = branchMap.get(s.branchId);
        const uom = uomMap.get(s.unitId);
        return {
          id: s.id,
          saleId: s.saleId,
          receiptNumber: s.receiptNumber,
          saleStatus: s.saleStatus,
          createdAt: s.createdAt.toISOString(),
          branchId: s.branchId,
          branchName: br?.name || 'Unknown',
          branchCode: br?.code || '-',
          customerName: s.customerName,
          unitCode: uom?.code || baseUom?.code || 'PCS',
          quantity: s.quantity,
          baseQuantity: s.baseQuantity,
          unitPrice: s.unitPrice,
          costSnapshot: s.costSnapshot,
          discount: s.discount,
          lineTotal: s.lineTotal,
          returnedQty: s.returnedQty,
        };
      });

      const purchasesHistory = poRows.map((p) => {
        const br = branchMap.get(p.branchId);
        const uom = uomMap.get(p.unitId);
        return {
          id: p.id,
          purchaseOrderId: p.purchaseOrderId,
          poNumber: p.poNumber,
          poStatus: p.poStatus,
          createdAt: p.createdAt.toISOString(),
          branchId: p.branchId,
          branchName: br?.name || 'Unknown',
          branchCode: br?.code || '-',
          supplierName: p.supplierName,
          unitCode: uom?.code || baseUom?.code || 'PCS',
          orderedQty: p.orderedQty,
          receivedQty: p.receivedQty,
          unitCost: p.unitCost,
          lineTotal: p.lineTotal,
        };
      });

      const transfersHistory = trfRows
        .filter((t) => branchId
          ? t.fromBranchId === branchId || t.toBranchId === branchId
          : req.branchAccessAll || (
              canAccessBranch(req, t.fromBranchId) && canAccessBranch(req, t.toBranchId)
            ))
        .map((t) => {
          const fromBr = branchMap.get(t.fromBranchId);
          const toBr = branchMap.get(t.toBranchId);
          return {
            id: t.id,
            transferNo: t.transferNo,
            status: t.status,
            quantity: t.quantity,
            notes: t.notes,
            dispatchedAt: t.dispatchedAt.toISOString(),
            receivedAt: t.receivedAt ? t.receivedAt.toISOString() : null,
            fromBranchCode: fromBr?.code || '-',
            fromBranchName: fromBr?.name || 'Unknown',
            toBranchCode: toBr?.code || '-',
            toBranchName: toBr?.name || 'Unknown',
          };
        });

      const auditHistory = auditRows.map((a) => {
        const br = a.branchId ? branchMap.get(a.branchId) : null;
        return {
          id: a.id,
          kind: 'audit' as const,
          createdAt: a.createdAt.toISOString(),
          branchId: a.branchId,
          branchName: br?.name || null,
          branchCode: br?.code || null,
          action: a.action,
          actorEmail: a.actorEmail,
          summary: a.summary,
        };
      });

      // Aggregate KPIs & Quantities In / Out Breakdown
      let totalOnHandMilli = 0;
      let totalDamagedMilli = 0;
      let totalInTransitMilli = 0;
      for (const b of formattedBalances) {
        totalOnHandMilli += toMilli(b.quantity);
        totalDamagedMilli += toMilli(b.damagedQuantity);
        totalInTransitMilli += toMilli(b.inTransitQuantity);
      }

      let totalPurchaseMilli = 0;
      let openingStockMilli = 0;
      let totalSellReturnMilli = 0;
      let stockTransfersInMilli = 0;
      let soldBaseMilli = 0;
      let adjustmentNetMilli = 0;
      let stockTransfersOutMilli = 0;
      let lastSoldAt: string | null = null;
      let lastRestockedAt: string | null = null;

      for (const m of movements) {
        const deltaMilli = toMilli(m.quantityDelta);
        if (m.movementType === 'purchase_receipt') {
          totalPurchaseMilli += Math.max(0, deltaMilli);
          if (!lastRestockedAt) lastRestockedAt = m.createdAt;
        } else if (m.movementType === 'opening') {
          openingStockMilli += Math.max(0, deltaMilli);
        } else if (m.movementType === 'return_sellable') {
          totalSellReturnMilli += Math.max(0, deltaMilli);
        } else if (m.movementType === 'transfer_in') {
          stockTransfersInMilli += Math.max(0, deltaMilli);
        } else if (m.movementType === 'sale') {
          soldBaseMilli += Math.abs(deltaMilli);
          if (!lastSoldAt) lastSoldAt = m.createdAt;
        } else if (m.movementType === 'transfer_out') {
          stockTransfersOutMilli += Math.abs(deltaMilli);
        } else if (['adjustment', 'damage', 'stock_count'].includes(m.movementType)) {
          adjustmentNetMilli += deltaMilli;
        }
      }

      let salesRevCents = 0;
      let cogsCents = 0;
      for (const s of salesHistory) {
        if (s.saleStatus === 'voided') continue;
        const soldQty = Number(s.quantity || 0);
        const retQty = Math.min(soldQty, Number(s.returnedQty || 0));
        const netRatio = soldQty > 0 ? Math.max(0, (soldQty - retQty) / soldQty) : 1;
        salesRevCents += Math.round(toCents(s.lineTotal) * netRatio);
        const netBaseQty = Math.max(0, Number(s.baseQuantity || 0) * netRatio);
        cogsCents += Math.round(netBaseQty * toCents(s.costSnapshot));
      }

      res.json({
        data: {
          product: {
            id: prod.id,
            sku: prod.sku,
            barcode: prod.barcode,
            name: prod.name,
            description: prod.description,
            categoryName: cat?.name || null,
            baseUnitCode: baseUom?.code || 'PCS',
            baseUnitName: baseUom?.name || 'Pieces',
            purchaseCost: prod.purchaseCost,
            sellingPrice: prod.sellingPrice,
            reorderThreshold: prod.reorderThreshold,
            taxable: prod.taxable,
            allowDecimalQuantity: prod.allowDecimalQuantity,
            isArchived: prod.isArchived,
            createdAt: prod.createdAt.toISOString(),
          },
          balances: formattedBalances,
          summary: {
            totalOnHand: fromMilli(totalOnHandMilli),
            totalDamaged: fromMilli(totalDamagedMilli),
            totalInTransit: fromMilli(totalInTransitMilli),
            totalSoldBaseQty: fromMilli(soldBaseMilli),
            totalReturnedBaseQty: fromMilli(totalSellReturnMilli),
            totalPurchasedBaseQty: fromMilli(totalPurchaseMilli + openingStockMilli),
            totalAdjustedBaseQty: fromMilli(adjustmentNetMilli),
            totalSalesRevenue: fromCents(salesRevCents),
            totalCostOfGoodsSold: fromCents(cogsCents),
            grossProfit: fromCents(salesRevCents - cogsCents),
            lastSoldAt,
            lastRestockedAt,
          },
          stockSummary: {
            totalPurchase: fromMilli(totalPurchaseMilli),
            openingStock: fromMilli(openingStockMilli),
            totalSellReturn: fromMilli(totalSellReturnMilli),
            stockTransfersIn: fromMilli(stockTransfersInMilli),
            totalSold: fromMilli(soldBaseMilli),
            totalStockAdjustment: fromMilli(Math.abs(adjustmentNetMilli)),
            totalDamagedOrQuarantined: fromMilli(totalDamagedMilli),
            stockTransfersOut: fromMilli(stockTransfersOutMilli),
            currentStock: fromMilli(totalOnHandMilli),
          },
          movements,
          salesHistory,
          purchasesHistory,
          transfersHistory,
          auditHistory,
        },
      });
    } catch (err) {
      console.error('Error loading product history:', err);
      res.status(500).json({ error: 'Failed to load product history.' });
    }
  }
);

// GET /api/v1/inventory/balances - Balances with reconciliation check
catalogueAndInventoryRouter.get(
  '/inventory/balances',
  requireAuth,
  requireTenantContext,
  requirePermission('inventory:view'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const branchId = req.query.branchId as string | undefined;

      if (branchId && !canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }
      const conditions = [eq(inventoryBalances.tenantId, tenantId)];
      if (branchId) {
        conditions.push(eq(inventoryBalances.branchId, branchId));
      } else if (!req.branchAccessAll) {
        conditions.push(inArray(inventoryBalances.branchId, req.branchIds || []));
      }

      const balRows = await db
        .select({
          id: inventoryBalances.id,
          branchId: inventoryBalances.branchId,
          productId: inventoryBalances.productId,
          quantity: inventoryBalances.quantity,
          damagedQuantity: inventoryBalances.damagedQuantity,
          inTransitQuantity: inventoryBalances.inTransitQuantity,
          updatedAt: inventoryBalances.updatedAt,
          sku: products.sku,
          productName: products.name,
          purchaseCost: products.purchaseCost,
          sellingPrice: products.sellingPrice,
          reorderThreshold: products.reorderThreshold,
          isArchived: products.isArchived,
          branchName: branches.name,
          branchCode: branches.code,
          unitCode: unitsOfMeasure.code,
          unitName: unitsOfMeasure.name,
        })
        .from(inventoryBalances)
        .innerJoin(products, eq(inventoryBalances.productId, products.id))
        .innerJoin(branches, eq(inventoryBalances.branchId, branches.id))
        .innerJoin(unitsOfMeasure, eq(products.baseUnitId, unitsOfMeasure.id))
        .where(and(...conditions))
        .orderBy(products.name);

      // Compute ledger sums for reconciliation
      const ledgerSums = await db
        .select({
          branchId: stockMovements.branchId,
          productId: stockMovements.productId,
          ledgerTotal: sql<string>`COALESCE(SUM(${stockMovements.quantityDelta}), 0)`,
        })
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.tenantId, tenantId),
            sql`${stockMovements.movementType} != 'return_damaged'`
          )
        )
        .groupBy(stockMovements.branchId, stockMovements.productId);

      const ledgerMap = new Map(
        ledgerSums.map((l) => [`${l.branchId}:${l.productId}`, l.ledgerTotal])
      );

      const enriched = balRows.map((b) => {
        const ledgerSum = ledgerMap.get(`${b.branchId}:${b.productId}`) ?? '0.00';
        const diff = toMilli(b.quantity) - toMilli(ledgerSum);
        return {
          ...b,
          ledgerSum: fromMilli(toMilli(ledgerSum)),
          reconciled: diff === 0,
        };
      });

      res.json({ data: enriched });
    } catch (err) {
      console.error('Error loading inventory balances:', err);
      res.status(500).json({ error: 'Failed to load inventory balances.' });
    }
  }
);

// GET /api/v1/inventory/movements
catalogueAndInventoryRouter.get(
  '/inventory/movements',
  requireAuth,
  requireTenantContext,
  requirePermission('inventory:view'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const branchId = req.query.branchId as string | undefined;
      const productId = req.query.productId as string | undefined;

      if (branchId && !canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }
      const conditions = [eq(stockMovements.tenantId, tenantId)];
      if (branchId) conditions.push(eq(stockMovements.branchId, branchId));
      else if (!req.branchAccessAll) conditions.push(inArray(stockMovements.branchId, req.branchIds || []));
      if (productId) conditions.push(eq(stockMovements.productId, productId));

      const rows = await db
        .select({
          id: stockMovements.id,
          branchId: stockMovements.branchId,
          branchName: branches.name,
          productId: stockMovements.productId,
          productName: products.name,
          sku: products.sku,
          quantityDelta: stockMovements.quantityDelta,
          balanceAfter: stockMovements.balanceAfter,
          movementType: stockMovements.movementType,
          sourceType: stockMovements.sourceType,
          sourceId: stockMovements.sourceId,
          reason: stockMovements.reason,
          createdAt: stockMovements.createdAt,
        })
        .from(stockMovements)
        .innerJoin(products, eq(stockMovements.productId, products.id))
        .innerJoin(branches, eq(stockMovements.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(desc(stockMovements.createdAt))
        .limit(200);

      res.json({ data: rows });
    } catch (err) {
      console.error('Error loading stock movements:', err);
      res.status(500).json({ error: 'Failed to load stock movement ledger.' });
    }
  }
);

// POST /api/v1/inventory/adjustments - Mandatory reason, supports adjustment, damage, or stock_count
catalogueAndInventoryRouter.post(
  '/inventory/adjustments',
  requireAuth,
  requireTenantContext,
  requirePermission('inventory:adjust'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const { branchId, productId, adjustmentType = 'adjustment', quantity, reason } = req.body;

      if (!branchId || !productId || quantity === undefined || !reason?.trim()) {
        return res.status(400).json({ error: 'Branch, product, quantity, and mandatory reason are required.' });
      }

      if (!Number.isFinite(Number(quantity))) {
        return res.status(422).json({ error: 'Enter a valid numeric adjustment quantity.' });
      }

      const branch = await verifyBranchBelongsToTenant(tenantId, branchId);
      if (!branch) {
        return res.status(404).json({ error: 'Branch not found.' });
      }
      if (!canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }

      const [prod] = await db
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.tenantId, tenantId)));
      if (!prod) {
        return res.status(404).json({ error: 'Product not found.' });
      }

      const result = await db.transaction(async (tx) => {
        await tx
          .insert(inventoryBalances)
          .values({ tenantId, branchId, productId, quantity: '0.00' })
          .onConflictDoNothing({
            target: [inventoryBalances.tenantId, inventoryBalances.branchId, inventoryBalances.productId],
          });

        const [bal] = await tx
          .select()
          .from(inventoryBalances)
          .where(and(
            eq(inventoryBalances.tenantId, tenantId),
            eq(inventoryBalances.branchId, branchId),
            eq(inventoryBalances.productId, productId),
          ))
          .for('update');

        if (!bal) throw new Error('INVENTORY_BALANCE_NOT_FOUND');

        const currentMilli = toMilli(bal.quantity);
        const inputMilli = toMilli(quantity);
        if (!prod.allowDecimalQuantity && !isWholeMilli(inputMilli)) {
          throw new Error('DECIMAL_QTY_DISALLOWED');
        }
        let deltaMilli = inputMilli;
        let damagedDeltaMilli = 0;
        let movementType = 'adjustment';

        if (adjustmentType === 'stock_count') {
          if (inputMilli < 0) throw new Error('NEGATIVE_COUNT');
          deltaMilli = inputMilli - currentMilli;
          movementType = 'stock_count';
        } else if (adjustmentType === 'damage') {
          if (inputMilli <= 0) throw new Error('INVALID_DAMAGE_QTY');
          deltaMilli = -inputMilli;
          damagedDeltaMilli = inputMilli;
          movementType = 'damage';
        } else if (deltaMilli === 0) {
          throw new Error('ZERO_ADJUSTMENT');
        }

        const newBalanceMilli = currentMilli + deltaMilli;
        if (!req.tenant!.allowNegativeStock && newBalanceMilli < 0) {
          throw new Error('NEGATIVE_STOCK_DISALLOWED');
        }

        const newDamagedMilli = toMilli(bal.damagedQuantity) + damagedDeltaMilli;

        const [updatedBal] = await tx
          .update(inventoryBalances)
          .set({
            quantity: fromMilli(newBalanceMilli),
            damagedQuantity: fromMilli(newDamagedMilli),
            updatedAt: new Date(),
          })
          .where(eq(inventoryBalances.id, bal.id))
          .returning();

        const [movement] = await tx
          .insert(stockMovements)
          .values({
            tenantId,
            branchId,
            productId,
            quantityDelta: fromMilli(deltaMilli),
            balanceAfter: fromMilli(newBalanceMilli),
            movementType,
            sourceType: 'manual_adjustment',
            sourceId: updatedBal.id,
            reason: reason.trim(),
            actorUserId: req.dbUser!.id,
          })
          .returning();

        await tx.insert(auditLogs).values({
          tenantId,
          branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'STOCK_ADJUSTED',
          entityType: 'inventory',
          entityId: productId,
          summary: {
            sku: prod.sku,
            adjustmentType,
            delta: fromMilli(deltaMilli),
            balanceAfter: fromMilli(newBalanceMilli),
            reason: reason.trim(),
          },
        });

        return { balance: updatedBal, movement };
      });

      res.status(201).json({ data: result });
    } catch (err: unknown) {
      const msg = (err as Error)?.message;
      if (msg === 'NEGATIVE_STOCK_DISALLOWED') {
        return res.status(409).json({ error: 'Adjustment would result in negative stock, which is disabled by business policy.' });
      }
      if (msg === 'DECIMAL_QTY_DISALLOWED') {
        return res.status(422).json({
          error: 'This product does not allow decimal quantities. Enter a whole number.',
        });
      }
      if (msg === 'NEGATIVE_COUNT' || msg === 'INVALID_DAMAGE_QTY' || msg === 'ZERO_ADJUSTMENT') {
        return res.status(422).json({
          error:
            msg === 'ZERO_ADJUSTMENT'
              ? 'Adjustment quantity cannot be zero.'
              : 'Invalid adjustment quantity.',
        });
      }
      console.error('Error adjusting stock:', err);
      res.status(500).json({ error: 'Failed to record stock adjustment.' });
    }
  }
);

// Branch Transfers (Two-step: dispatch -> in_transit -> receive)
catalogueAndInventoryRouter.get(
  '/inventory/transfers',
  requireAuth,
  requireTenantContext,
  requirePermission('inventory:view'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const rows = await db
        .select()
        .from(stockTransfers)
        .where(and(
          eq(stockTransfers.tenantId, tenantId),
          ...(req.branchAccessAll
            ? []
            : [
                inArray(stockTransfers.fromBranchId, req.branchIds || []),
                inArray(stockTransfers.toBranchId, req.branchIds || []),
              ])
        ))
        .orderBy(desc(stockTransfers.dispatchedAt));

      const branchList = await db.select().from(branches).where(eq(branches.tenantId, tenantId));
      const prodList = await db.select().from(products).where(eq(products.tenantId, tenantId));
      const bMap = new Map(branchList.map((b) => [b.id, b]));
      const pMap = new Map(prodList.map((p) => [p.id, p]));

      const enriched = rows.map((t) => ({
        ...t,
        fromBranch: bMap.get(t.fromBranchId) || null,
        toBranch: bMap.get(t.toBranchId) || null,
        product: pMap.get(t.productId) || null,
      }));

      res.json({ data: enriched });
    } catch (err) {
      console.error('Error listing transfers:', err);
      res.status(500).json({ error: 'Failed to load branch transfers.' });
    }
  }
);

catalogueAndInventoryRouter.post(
  '/inventory/transfers',
  requireAuth,
  requireTenantContext,
  requirePermission('inventory:transfer'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const { fromBranchId, toBranchId, productId, quantity, notes } = req.body;

      if (!fromBranchId || !toBranchId || !productId || !quantity) {
        return res.status(400).json({ error: 'Source branch, destination branch, product, and quantity are required.' });
      }
      if (fromBranchId === toBranchId) {
        return res.status(422).json({ error: 'Source and destination branches must differ.' });
      }

      const qtyMilli = toMilli(quantity);
      if (qtyMilli <= 0) {
        return res.status(422).json({ error: 'Transfer quantity must be positive.' });
      }

      const fromBranch = await verifyBranchBelongsToTenant(tenantId, fromBranchId);
      const toBranch = await verifyBranchBelongsToTenant(tenantId, toBranchId);
      if (!fromBranch || !toBranch) {
        return res.status(404).json({ error: 'Branch not found.' });
      }
      if (!canAccessBranch(req, fromBranchId) || !canAccessBranch(req, toBranchId)) {
        return res.status(403).json({ error: 'You must be assigned to both branches to dispatch a transfer.' });
      }

      const [prod] = await db
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.tenantId, tenantId)));
      if (!prod) {
        return res.status(404).json({ error: 'Product not found.' });
      }
      if (!prod.allowDecimalQuantity && !isWholeMilli(qtyMilli)) {
        return res.status(422).json({
          error: `"${prod.name}" does not allow decimal quantities. Transfer quantity must be a whole number.`,
        });
      }

      const created = await db.transaction(async (tx) => {
        // Create both balance rows in a stable order, then lock both in that
        // same order. Opposite-direction transfers cannot acquire the same
        // pair of branch rows in conflicting orders.
        for (const branchId of [fromBranchId, toBranchId].sort()) {
          await tx
            .insert(inventoryBalances)
            .values({ tenantId, branchId, productId, quantity: '0.00' })
            .onConflictDoNothing({
              target: [inventoryBalances.tenantId, inventoryBalances.branchId, inventoryBalances.productId],
            });
        }

        const lockedBalances = await tx
          .select()
          .from(inventoryBalances)
          .where(and(
            eq(inventoryBalances.tenantId, tenantId),
            inArray(inventoryBalances.branchId, [fromBranchId, toBranchId]),
            eq(inventoryBalances.productId, productId),
          ))
          .orderBy(inventoryBalances.branchId)
          .for('update');

        const balanceByBranch = new Map(lockedBalances.map((balance) => [balance.branchId, balance]));
        const srcBal = balanceByBranch.get(fromBranchId);
        if (!srcBal || !balanceByBranch.has(toBranchId)) throw new Error('INVENTORY_BALANCE_NOT_FOUND');

        const srcQtyMilli = toMilli(srcBal.quantity);
        if (!req.tenant!.allowNegativeStock && srcQtyMilli < qtyMilli) {
          throw new Error('INSUFFICIENT_STOCK');
        }

        const [updatedSrc] = await tx
          .update(inventoryBalances)
          .set({
            quantity: sql`${inventoryBalances.quantity} - ${fromMilli(qtyMilli)}`,
            updatedAt: new Date(),
          })
          .where(and(
            eq(inventoryBalances.tenantId, tenantId),
            eq(inventoryBalances.branchId, fromBranchId),
            eq(inventoryBalances.productId, productId),
            ...(req.tenant!.allowNegativeStock ? [] : [sql`${inventoryBalances.quantity} >= ${fromMilli(qtyMilli)}`]),
          ))
          .returning({ quantity: inventoryBalances.quantity });

        if (!updatedSrc) throw new Error('INSUFFICIENT_STOCK');
        const newSrcMilli = toMilli(updatedSrc.quantity);

        // The destination row is already locked in the same deterministic order.
        const [updatedDst] = await tx
          .update(inventoryBalances)
          .set({
            inTransitQuantity: sql`${inventoryBalances.inTransitQuantity} + ${fromMilli(qtyMilli)}`,
            updatedAt: new Date(),
          })
          .where(and(
            eq(inventoryBalances.tenantId, tenantId),
            eq(inventoryBalances.branchId, toBranchId),
            eq(inventoryBalances.productId, productId),
          ))
          .returning({ inTransitQuantity: inventoryBalances.inTransitQuantity });

        if (!updatedDst) throw new Error('INVENTORY_BALANCE_NOT_FOUND');
        const transferNo = `TRF-${Date.now().toString().slice(-6)}`;
        const [transfer] = await tx
          .insert(stockTransfers)
          .values({
            tenantId,
            transferNo,
            fromBranchId,
            toBranchId,
            productId,
            quantity: fromMilli(qtyMilli),
            status: 'in_transit',
            notes: notes?.trim() || null,
            dispatchedBy: req.dbUser!.id,
          })
          .returning();

        await tx.insert(stockMovements).values({
          tenantId,
          branchId: fromBranchId,
          productId,
          quantityDelta: fromMilli(-qtyMilli),
          balanceAfter: fromMilli(newSrcMilli),
          movementType: 'transfer_out',
          sourceType: 'stock_transfer',
          sourceId: transfer.id,
          reason: `Dispatched to ${toBranch.name} (${transferNo})`,
          actorUserId: req.dbUser!.id,
        });

        await tx.insert(auditLogs).values({
          tenantId,
          branchId: fromBranchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'TRANSFER_DISPATCHED',
          entityType: 'stock_transfer',
          entityId: transfer.id,
          summary: { transferNo, from: fromBranch.code, to: toBranch.code, qty: fromMilli(qtyMilli) },
        });

        return transfer;
      });

      res.status(201).json({ data: created });
    } catch (err: unknown) {
      if ((err as Error)?.message === 'INSUFFICIENT_STOCK') {
        return res.status(409).json({ error: 'Insufficient stock at source branch for transfer.' });
      }
      console.error('Error creating transfer:', err);
      res.status(500).json({ error: 'Failed to dispatch branch transfer.' });
    }
  }
);

catalogueAndInventoryRouter.post(
  '/inventory/transfers/:id/receive',
  requireAuth,
  requireTenantContext,
  requirePermission('inventory:transfer'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const transferId = req.params.id;

      const updated = await db.transaction(async (tx) => {
        const [transfer] = await tx
          .select()
          .from(stockTransfers)
          .where(and(eq(stockTransfers.id, transferId), eq(stockTransfers.tenantId, tenantId)))
          .for('update');

        if (!transfer || !canAccessBranch(req, transfer.toBranchId)) throw new Error('NOT_FOUND');
        if (transfer.status !== 'in_transit') throw new Error('ALREADY_PROCESSED');

        const qtyMilli = toMilli(transfer.quantity);
        await tx
          .insert(inventoryBalances)
          .values({
            tenantId,
            branchId: transfer.toBranchId,
            productId: transfer.productId,
            quantity: '0.00',
          })
          .onConflictDoNothing({
            target: [inventoryBalances.tenantId, inventoryBalances.branchId, inventoryBalances.productId],
          });

        const [updatedDst] = await tx
          .update(inventoryBalances)
          .set({
            quantity: sql`${inventoryBalances.quantity} + ${fromMilli(qtyMilli)}`,
            inTransitQuantity: sql`GREATEST(0, ${inventoryBalances.inTransitQuantity} - ${fromMilli(qtyMilli)})`,
            updatedAt: new Date(),
          })
          .where(and(
            eq(inventoryBalances.tenantId, tenantId),
            eq(inventoryBalances.branchId, transfer.toBranchId),
            eq(inventoryBalances.productId, transfer.productId),
          ))
          .returning({
            quantity: inventoryBalances.quantity,
            inTransitQuantity: inventoryBalances.inTransitQuantity,
          });

        if (!updatedDst) throw new Error('INVENTORY_BALANCE_NOT_FOUND');
        const newQtyMilli = toMilli(updatedDst.quantity);

        const [done] = await tx
          .update(stockTransfers)
          .set({
            status: 'received',
            receivedBy: req.dbUser!.id,
            receivedAt: new Date(),
          })
          .where(eq(stockTransfers.id, transfer.id))
          .returning();

        await tx.insert(stockMovements).values({
          tenantId,
          branchId: transfer.toBranchId,
          productId: transfer.productId,
          quantityDelta: fromMilli(qtyMilli),
          balanceAfter: fromMilli(newQtyMilli),
          movementType: 'transfer_in',
          sourceType: 'stock_transfer',
          sourceId: transfer.id,
          reason: `Received transfer ${transfer.transferNo}`,
          actorUserId: req.dbUser!.id,
        });

        await tx.insert(auditLogs).values({
          tenantId,
          branchId: transfer.toBranchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'TRANSFER_RECEIVED',
          entityType: 'stock_transfer',
          entityId: transfer.id,
          summary: { transferNo: transfer.transferNo, qty: transfer.quantity },
        });

        return done;
      });

      res.json({ data: updated });
    } catch (err: unknown) {
      const msg = (err as Error)?.message;
      if (msg === 'NOT_FOUND') return res.status(404).json({ error: 'Transfer not found.' });
      if (msg === 'ALREADY_PROCESSED') return res.status(409).json({ error: 'Transfer has already been received.' });
      console.error('Error receiving transfer:', err);
      res.status(500).json({ error: 'Failed to receive branch transfer.' });
    }
  }
);
