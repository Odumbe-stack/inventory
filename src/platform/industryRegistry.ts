/**
 * GBMP industry and module vocabulary.
 *
 * This registry is application-level configuration only. It does not grant
 * access, activate subscriptions, or replace server-side authorization.
 * Those controls must be implemented and enforced by the API before modules
 * are exposed to customers.
 */

export type IndustryKey =
  | 'hardware_retail'
  | 'wholesale_distribution'
  | 'hospitality'
  | 'property_management'
  | 'manufacturing'
  | 'transport_logistics'
  | 'construction'
  | 'healthcare'
  | 'education'
  | 'agriculture'
  | 'professional_services';

export type BusinessModuleKey =
  | 'dashboard'
  | 'contacts'
  | 'catalogue'
  | 'sales'
  | 'invoicing'
  | 'payments'
  | 'expenses'
  | 'procurement'
  | 'documents'
  | 'reporting'
  | 'inventory'
  | 'point_of_sale'
  | 'wholesale_orders'
  | 'reservations'
  | 'guest_management'
  | 'housekeeping'
  | 'properties'
  | 'rental_units'
  | 'leases'
  | 'rent_collection'
  | 'maintenance'
  | 'bill_of_materials'
  | 'production'
  | 'quality_control'
  | 'fleet'
  | 'trip_management'
  | 'project_management'
  | 'patient_records'
  | 'appointments'
  | 'student_records'
  | 'course_management'
  | 'farm_operations'
  | 'service_jobs';

export interface IndustryDefinition {
  key: IndustryKey;
  label: string;
  description: string;
  modules: readonly BusinessModuleKey[];
}

export const SHARED_BUSINESS_MODULES = [
  'dashboard',
  'contacts',
  'catalogue',
  'sales',
  'invoicing',
  'payments',
  'expenses',
  'procurement',
  'documents',
  'reporting',
] as const satisfies readonly BusinessModuleKey[];

export const INDUSTRY_DEFINITIONS: readonly IndustryDefinition[] = [
  {
    key: 'hardware_retail',
    label: 'Hardware & Retail',
    description: 'Retail counters, stock control, purchasing and branch operations.',
    modules: ['inventory', 'point_of_sale'],
  },
  {
    key: 'wholesale_distribution',
    label: 'Wholesale & Distribution',
    description: 'Bulk orders, customer pricing, fulfilment and distribution.',
    modules: ['inventory', 'wholesale_orders'],
  },
  {
    key: 'hospitality',
    label: 'Hospitality & BnB',
    description: 'Accommodation availability, reservations, guests and housekeeping.',
    modules: ['reservations', 'guest_management', 'housekeeping'],
  },
  {
    key: 'property_management',
    label: 'Property & Rental Management',
    description: 'Properties, rental units, leases, rent collection and maintenance.',
    modules: ['properties', 'rental_units', 'leases', 'rent_collection', 'maintenance'],
  },
  {
    key: 'manufacturing',
    label: 'Manufacturing',
    description: 'Production planning, bills of materials and quality workflows.',
    modules: ['inventory', 'bill_of_materials', 'production', 'quality_control'],
  },
  {
    key: 'transport_logistics',
    label: 'Transport & Logistics',
    description: 'Fleet operations, trips, dispatch and logistics services.',
    modules: ['fleet', 'trip_management'],
  },
  {
    key: 'construction',
    label: 'Construction',
    description: 'Projects, materials, procurement and site operations.',
    modules: ['inventory', 'project_management'],
  },
  {
    key: 'healthcare',
    label: 'Healthcare',
    description: 'Patient administration and appointment workflows.',
    modules: ['patient_records', 'appointments'],
  },
  {
    key: 'education',
    label: 'Education',
    description: 'Student administration and course management.',
    modules: ['student_records', 'course_management'],
  },
  {
    key: 'agriculture',
    label: 'Agriculture',
    description: 'Farm operations, inputs, harvest and produce workflows.',
    modules: ['inventory', 'farm_operations'],
  },
  {
    key: 'professional_services',
    label: 'Professional Services',
    description: 'Client services, service jobs, billing and documents.',
    modules: ['service_jobs'],
  },
] as const;

export function getIndustryDefinition(
  industry: IndustryKey
): IndustryDefinition | undefined {
  return INDUSTRY_DEFINITIONS.find((definition) => definition.key === industry);
}
