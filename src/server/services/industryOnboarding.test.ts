import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getOnboardingIndustries,
  isIndustryKey,
  isOnboardingEnabledIndustry,
} from '../../platform/industryRegistry.ts';

test('only operational or onboarding-enabled industries can be selected', () => {
  const keys = getOnboardingIndustries().map((industry) => industry.key);
  assert.deepEqual(keys.sort(), ['hardware_retail', 'hospitality', 'property_management'].sort());
});

test('industry validation rejects unknown and defined-only keys', () => {
  assert.equal(isIndustryKey('property_management'), true);
  assert.equal(isIndustryKey('not_an_industry'), false);
  assert.equal(isOnboardingEnabledIndustry('hardware_retail'), true);
  assert.equal(isOnboardingEnabledIndustry('manufacturing'), false);
  assert.equal(isOnboardingEnabledIndustry(undefined), false);
});
