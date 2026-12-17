# GBMP-02 — Industry-Aware Business Onboarding Plan

**Status:** Design proposal only. No application code, schema, database, seed data, production data, secrets, or deployment changes are included in this branch.

## 1. Purpose

Replace hardware-assuming business creation with an explicit, industry-aware onboarding flow while preserving existing HIMS/Hardware & Retail businesses.

A business must have a recorded industry profile before its workspace is provisioned. Industry selection is a classification input; it must not automatically grant access to unfinished modules.

## 2. Confirmed current-state findings

### Database
- `tenants` is the current business record and already owns the existing `tenant_id` data boundary.
- The table has no `industry_key` or business-type field.
- It stores shared settings such as name, slug, currency, timezone, tax configuration, receipt details, status and license tier.
- `Tenant` in `src/types/hims.ts` also has no industry field.

### Provisioning
- `POST /api/v1/tenants` in `src/server/routes/authAndTenants.ts` creates a tenant, main branch, owner membership, a hardware-oriented set of units of measure, and the categories `General Hardware` and `Building Materials`.
- `GET /api/v1/me` currently calls `bootstrapInitialTenantIfEmpty` before loading memberships.
- `src/server/seed.ts` creates the first business using the name suffix `Hardware Business`, a MAIN branch, hardware-oriented units and the two hardware categories.
- The bootstrap function is therefore not just a seed helper; it is part of the authenticated first-login path.

### Frontend
- `src/context/AuthContext.tsx` expects `/api/v1/me` to return an active tenant and membership.
- `src/App.tsx` renders the existing workspace or a generic load error; there is no industry onboarding state or setup wizard.
- The active business selector in `AppShell.tsx` switches between existing tenant memberships. It is not a create-business onboarding flow.
- Existing navigation and most operational screens are still Hardware/Retail-oriented.

### Schema-upgrade mechanism — important safety concern
- `src/db/index.ts` contains `ensureSchemaUpgrades()`, which runs raw SQL DDL and currently includes M-Pesa tables.
- `requireTenantContext` in `src/server/middleware.ts` calls this upgrade function for M-Pesa endpoints.
- Do not add GBMP onboarding DDL to this function. It is coupled to M-Pesa schema setup and a database advisory lock, and M-Pesa is explicitly on hold.
- Any future industry migration must use a separately reviewed, versioned migration process and must not change M-Pesa code or schema.

## 3. Recommended domain model

### 3.1 Keep the existing business boundary

For this phase, one existing `tenants` row continues to represent one business. Preserve all existing `tenant_id` scoping and branch relationships.

Do not introduce the future organization/multi-business grouping in the onboarding migration. That is a separate architecture phase.

### 3.2 Add one typed industry classification to the business

Proposed schema change (not implemented):

- Add `industry_key` to `tenants`.
- Use the same stable keys as `src/platform/industryRegistry.ts`, for example `hardware_retail`, `hospitality`, and `property_management`.
- Backfill existing business rows to `hardware_retail` only after validating that existing production tenants are indeed the legacy hardware/retail businesses.
- Make the field required after backfill and validation.
- Do not rely on a generic JSON settings field for this core classification.
- Do not add module-entitlement or permission fields to the `tenants` row. Industry, module availability, subscription entitlement and user authorization are different concepts.

The first migration should be additive and reversible where practical. It must not rename, delete, or rewrite existing tenant, branch, product, stock, sale, payment, supplier, or audit records.

### 3.3 Keep industry configuration separate from business permissions

The industry key answers: “What kind of business is this?”

Future module configuration answers: “Which capabilities are available to this business?”

Subscription entitlement answers: “Which capabilities has this business paid or been approved to use?”

User permissions answer: “What may this signed-in user do?”

The server must enforce all relevant checks. Hiding a navigation item is not security.

## 4. Onboarding workflow

### Proposed user journey

1. User authenticates with Supabase.
2. Frontend requests the user's account context.
3. If active memberships exist, load the selected business exactly as today.
4. If the user has no active membership, return an explicit onboarding state rather than silently creating a Hardware Business or showing an ambiguous generic load error.
5. User enters business name, chooses an available industry, and supplies the initial branch name/code and basic locale settings.
6. Frontend submits the onboarding request to the authenticated API.
7. Backend validates the industry against the server-side registry and confirms that the industry has an enabled onboarding profile.
8. Backend creates the business, main branch, owner membership, industry-appropriate reference data and audit event in one database transaction.
9. API returns the created business and its membership context.
10. Frontend refreshes account context and opens only the modules that are actually implemented, enabled and authorized.

### API contract proposal

**Account context**

Keep `GET /api/v1/me` read-oriented. When no active membership exists, return an explicit onboarding-required response shape that the frontend can handle without treating it as a failed login.

Proposed no-membership payload concept:

```json
{
  "data": {
    "user": {},
    "memberships": [],
    "activeTenant": null,
    "activeMembership": null,
    "branches": [],
    "onboardingRequired": true
  }
}
```

This is a contract proposal, not current API behavior.

**Business creation**

Keep the existing authenticated `POST /api/v1/tenants` route initially to avoid introducing a duplicate endpoint, but extend its validated request with a required `industryKey`.

Proposed request concept:

```json
{
  "name": "Example Business",
  "industryKey": "hardware_retail",
  "currency": "KES",
  "timezone": "Africa/Nairobi",
  "branchName": "Main Branch",
  "branchCode": "MAIN"
}
```

The server must reject unknown, unsupported or disabled industry keys with a clear 4xx response. Never trust a client-supplied module list or permissions.

## 5. Initial data profiles

Move default reference data out of the generic tenant-creation route and into explicit, tested industry provisioning profiles.

### Hardware & Retail profile

Preserve the current hardware/retail defaults for new businesses classified as `hardware_retail`:
- Existing standard units of measure.
- Existing categories `General Hardware` and `Building Materials`.
- Existing MAIN branch and owner membership behavior.

Do not change the reference data of existing businesses as part of this onboarding work.

### Hospitality profile

Do not seed retail-only categories such as General Hardware or Building Materials. A future hospitality profile should create only the minimum reference data required by the implemented hospitality workflows (for example accommodation unit types), using typed hospitality domain tables when those modules are built.

### Property & Rental profile

Do not seed retail-only categories. A future property profile should initialize only the configuration required by the implemented property workflows (for example property/unit classifications and rent settings). Long-term leases and rent schedules must remain distinct from nightly hospitality reservations.

### Other industries

The registry may describe future industries, but onboarding must not imply that a full operational workspace exists when its domain workflows are not implemented.

## 6. Industry availability and safe rollout

The existing application currently exposes a Hardware/Retail workspace. The first release of industry-aware onboarding should therefore distinguish:

- **Defined:** industry exists in the platform vocabulary.
- **Onboarding-enabled:** backend has a validated provisioning profile for it.
- **Operationally supported:** the required workspace screens, API workflows, authorization and tests are implemented.

Only industries that are onboarding-enabled should be selectable for business creation. Only implemented and enabled modules should appear in a business workspace.

Do not mark all registry industries as supported merely because their keys exist.

Recommended staged rollout:
1. Preserve Hardware/Retail as the fully supported legacy workspace.
2. Add the industry classification and explicit onboarding state.
3. Enable additional industry choices only alongside their minimum viable typed domain workflows and tests.
4. Add module activation and entitlement enforcement as a separate phase.

## 7. First-login and legacy compatibility rules

- Existing businesses must be classified without changing their operational data.
- Existing active memberships must continue to load the same business and branches.
- Existing HIMS users must retain their existing access and role permissions.
- Do not automatically convert a user with no active membership into a member of an arbitrary existing tenant.
- Do not silently assign `hardware_retail` to a newly created business when the client omitted industry selection.
- A user with no membership must receive a deliberate onboarding or access-denied state; the backend must not leak other businesses or membership details.
- Preserve the legacy HIMS navigation/session key fallback already introduced in GBMP-01.

## 8. Implementation sequence after design approval

1. **Migration preparation:** inspect actual tenant rows and validate the proposed backfill; prepare a standalone versioned migration with rollback notes.
2. **Domain contract:** extend the tenant schema/type and API response with `industryKey`; validate keys server-side.
3. **Provisioning profiles:** extract reference-data creation into separate, transaction-safe industry profile functions.
4. **First-login behavior:** stop automatic hardware tenant creation and return a deliberate onboarding-required state.
5. **Frontend onboarding:** add a dedicated business setup flow; preserve existing membership loading and tenant switching.
6. **Workspace gating:** keep unimplemented industry modules unavailable; never expose HIMS screens to unsupported industry workspaces by accident.
7. **Auditability:** record business creation and selected industry in the existing audit trail.
8. **Tests and preview:** cover supported/unsupported industry keys, duplicate submissions, transaction rollback, existing tenant compatibility, first login, invited users, branch ownership, and tenant isolation.

## 9. Required tests

- Existing tenant rows receive the correct industry classification after migration.
- Existing users with active memberships still load their original tenant.
- First-time authenticated user sees onboarding rather than an automatically created hardware business.
- Unsupported or malformed industry key is rejected.
- New business, branch, owner membership, reference data and audit record are atomic.
- Failed reference-data creation rolls back the whole business setup.
- Repeated submission does not create duplicate businesses accidentally; use an idempotency strategy or safe duplicate handling.
- User cannot read or select another tenant without active membership.
- A selected industry does not grant module access or permissions.
- Hardware/Retail defaults remain unchanged for newly created hardware businesses.
- Hospitality and Property profiles do not receive hardware-only reference data.
- No M-Pesa payment, schema, callback, reconciliation or supplier-payment behavior changes.

## 10. Approval boundaries

This branch contains only this plan. The following actions remain deferred until separately authorized:

- Any database migration or schema change.
- Any runtime schema-upgrade change.
- Any production data backfill or mutation.
- Any M-Pesa or payment workflow change.
- Any environment variable, secret, billing or deployment change.
- Any merge to `main`.

## 11. Definition of done for GBMP-02

GBMP-02 is complete only when:
- Industry is a persisted, validated business attribute.
- Existing businesses remain correctly classified and fully operational.
- First-time users explicitly choose a supported industry before business provisioning.
- Provisioning creates only the selected industry's safe initial reference data.
- Unsupported industries cannot accidentally enter the Hardware/Retail workspace.
- API authorization and tenant isolation remain enforced.
- All required tests pass and the preview is manually reviewed before merge approval.
