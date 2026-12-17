-- GBMP-02: identify each business by a validated industry key.
-- Existing businesses remain NULL until their real industry has been reviewed.
-- New business creation requires an industry key at the API boundary.
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS industry_key text;

ALTER TABLE tenants
  ADD CONSTRAINT tenants_industry_key_check
  CHECK (
    industry_key IS NULL OR industry_key IN (
      'hardware_retail',
      'wholesale_distribution',
      'hospitality',
      'property_management',
      'manufacturing',
      'transport_logistics',
      'construction',
      'healthcare',
      'education',
      'agriculture',
      'professional_services'
    )
  );
