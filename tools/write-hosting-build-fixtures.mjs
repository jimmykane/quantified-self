import { mkdir, writeFile } from 'node:fs/promises';
import { buildPublicPricingSnapshot } from './generate-public-pricing-snapshot.mjs';

const generatedAt = '2026-01-01T00:00:00.000Z';

function price(interval, amount) {
  return {
    id: `price_ci_${interval}`,
    active: true,
    currency: 'usd',
    unit_amount: amount,
    description: null,
    type: 'recurring',
    interval,
    interval_count: 1,
    trial_period_days: null,
  };
}

const pricing = buildPublicPricingSnapshot([{
  id: 'product_ci_pro',
  active: true,
  name: 'CI Pro',
  description: null,
  role: 'pro',
  images: [],
  metadata: { firebaseRole: 'pro' },
  prices: [price('month', 500), price('year', 5000)],
}], generatedAt);

const releases = {
  version: 1,
  generatedAt,
  posts: [{
    id: 'ci-release',
    title: 'CI release',
    description: 'Synthetic **release notes** for the Hosting build check.',
    date: generatedAt,
    published: true,
    type: 'minor',
    version: '1.0.0',
  }],
};

await mkdir('tmp', { recursive: true });

await writeFile('tmp/public-pricing-snapshot.json', JSON.stringify(pricing), { flag: 'wx' });

await writeFile('tmp/public-releases-snapshot.json', JSON.stringify(releases), { flag: 'wx' });
