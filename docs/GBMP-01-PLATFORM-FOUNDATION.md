# GBMP-01 — Platform Foundation

## Objective

Evolve the existing Hardware Inventory Management System into the General Business Management Platform (GBMP) without replacing the working product or disrupting existing businesses.

## Product model

GBMP is one central platform with configurable industry workspaces. Where useful, an industry may later have a standalone frontend, but it must use the same platform identity, API, authorization model and business data.

## Architecture direction

1. **Platform core** — identity, organizations, businesses, branches, memberships, roles, permissions, audit and platform configuration.
2. **Shared business capabilities** — contacts, catalogue, sales, invoicing, payments, expenses, procurement, documents and reporting.
3. **Industry domains** — typed workflows such as retail stock/POS, hospitality reservations, rental leases, manufacturing production and transport trips.
4. **Configured workspace** — the modules and workflow experience selected for a business, constrained by subscription entitlements and user permissions.

The initial implementation remains a modular monolith using React, Tailwind CSS, Node.js, Express, PostgreSQL and the existing Drizzle ORM. Microservices are not part of this phase.

## Tenant and business boundaries

The existing `tenants` records continue to represent individual businesses during this transition. Existing `tenant_id` scoping remains the data-isolation boundary. A future organization layer may group multiple businesses, but that requires a separately reviewed database design and migration.

Do not confuse platform tenants with people renting accommodation. The property domain should use names such as `rental_tenants` or `occupants`.

## Industry workspace distinctions

- Hardware/Retail and Property/BnB are the first pilot workspaces.
- Hospitality reservations, room availability, guest check-in/check-out and housekeeping are distinct from long-term rental leases, rent schedules and deposits.
- A catalogue item may represent a stock-tracked product or a service/non-stock offering. Service sales must not create inventory movements.
- Industry-specific high-value workflows must use typed domain tables and services, not a generic JSON-only data model.

## Module controls

Module availability, subscription entitlement and user permissions are separate concepts. Hiding a navigation item is not authorization. Every protected API operation must enforce tenant scope, module entitlement and the user's permission on the server.

The initial industry registry added in `src/platform/industryRegistry.ts` is a vocabulary/configuration foundation only. It is not yet connected to onboarding, navigation or backend access enforcement.

## GBMP-01 implementation boundary

Included:
- Public-facing GBMP browser metadata and workspace branding.
- Consistent GBMP health-service identity in both Express entry points.
- A typed application-level industry and module registry.
- A transition-safe navigation key that can still restore the previous HIMS session section.
- Documentation of the platform direction and implementation boundaries.

Deferred:
- Database schema or data migrations.
- Industry selection in tenant onboarding.
- Replacing hardware-specific seed categories and units.
- Module activation, subscription entitlements and server-side module authorization.
- Refactoring business routes into domain services.
- Multi-organization/multi-business administration.
- Payment-provider changes, M-Pesa, financial workflow changes and production deployment.

## Safety and release rules

- Preserve existing HIMS hardware/retail workflows and data.
- Do not change production data or deploy from this branch.
- Do not change secrets, environment variables, billing or database migrations in this phase.
- M-Pesa remains on hold; do not create STK pushes, change payment states, process reversals or alter M-Pesa schemas/workflows.
- Review and test the branch before proposing a pull request. Merge and deployment require separate explicit approval.
