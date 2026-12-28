import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPublicPricingSnapshot,
  decodeFirestoreValue,
  fetchPublicPricingProducts,
  sanitizePrice,
  sanitizeProduct,
} from './generate-public-pricing-snapshot.mjs';

function firestoreDocument(id, fields) {
  return {
    name: `projects/quantified-self-io/databases/(default)/documents/products/${id}`,
    fields,
  };
}

function stringValue(value) {
  return { stringValue: value };
}

function integerValue(value) {
  return { integerValue: String(value) };
}

function priceDocument(id, role) {
  return firestoreDocument(id, {
    active: { booleanValue: true },
    currency: stringValue('usd'),
    unit_amount: integerValue(500),
    type: stringValue('recurring'),
    interval: stringValue('month'),
    metadata: {
      mapValue: {
        fields: {
          firebaseRole: stringValue(role),
          trial_days: stringValue('30'),
          internal_note: stringValue('must not be rendered'),
        },
      },
    },
  });
}

test('decodes Firestore document values without preserving unsupported types', () => {
  assert.deepEqual(decodeFirestoreValue({
    mapValue: {
      fields: {
        name: stringValue('Basic'),
        amount: integerValue(500),
        tags: { arrayValue: { values: [stringValue('membership')] } },
      },
    },
  }), {
    name: 'Basic',
    amount: 500,
    tags: ['membership'],
  });
  assert.equal(decodeFirestoreValue({ timestampValue: '2026-09-04T00:00:00Z' }), undefined);
});

test('sanitizes pricing documents to the exact public rendering fields', () => {
  const product = sanitizeProduct(firestoreDocument('membership', {
    active: { booleanValue: true },
    name: stringValue('Membership'),
    metadata: {
      mapValue: {
        fields: {
          firebaseRole: stringValue('basic'),
          api_secret: stringValue('must not be rendered'),
        },
      },
    },
  }));

  const price = sanitizePrice(priceDocument('price_basic_monthly', 'basic'));

  assert.deepEqual(product.metadata, { firebaseRole: 'basic' });
  assert.deepEqual(price.metadata, { firebaseRole: 'basic', trial_days: '30' });
  assert.equal('api_secret' in product.metadata, false);
  assert.equal('internal_note' in price.metadata, false);
});

const proPrice = {
  active: true,
  type: 'recurring',
  interval: 'month',
  currency: 'usd',
  unit_amount: 500,
};

const pro = { id: 'pro', active: true, metadata: { firebaseRole: 'pro' }, prices: [proPrice] };
const basic = { id: 'basic', active: true, metadata: { firebaseRole: 'basic' }, prices: [proPrice] };

test('only includes renderable Pro offers in a Pro-only or mixed source catalog', () => {
  const withConflicts = { ...pro, prices: [proPrice, { ...proPrice, metadata: { firebaseRole: 'basic' } }] };
  const expected = { ...pro, prices: [{ ...proPrice, trial_period_days: null, metadata: { trial_days: '0' } }] };
  assert.deepEqual(buildPublicPricingSnapshot([withConflicts]).products, [expected]);
  assert.deepEqual(buildPublicPricingSnapshot([basic, withConflicts]).products, [expected]);
});

test('removes trial terms before the public snapshot can be served to browsers', () => {
  const source = { ...pro, prices: [{ ...proPrice, trial_period_days: 30, metadata: { trial_days: '30', role: 'pro' } }] };
  assert.deepEqual(buildPublicPricingSnapshot([source]).products[0].prices[0], {
    ...proPrice, trial_period_days: null, metadata: { trial_days: '0', role: 'pro' },
  });
});

test('rejects a snapshot without an active renderable Pro offer', () => {
  for (const product of [
    basic,
    { ...basic, prices: [{ ...proPrice, metadata: { firebaseRole: 'pro' } }] },
    { ...pro, active: false },
    { ...pro, prices: [] },
    { ...pro, prices: [{ ...proPrice, active: false }] },
    { ...pro, prices: [{ ...proPrice, unit_amount: 0 }] },
    { ...pro, prices: [{ ...proPrice, currency: 'invalid' }] },
    { ...pro, prices: [{ ...proPrice, metadata: { firebaseRole: 'pro', role: 'basic' } }] },
    { ...pro, metadata: {}, prices: [{ ...proPrice, metadata: { firebaseRole: 'pro' } }] },
  ]) {
    assert.throws(() => buildPublicPricingSnapshot([product]), /active Pro recurring price/);
  }
});

test('follows pagination and fetches active nested prices from the public catalog', async () => {
  const basicProduct = firestoreDocument('membership', {
    active: { booleanValue: true },
    name: stringValue('Membership'),
  });

  const proProduct = firestoreDocument('membership-pro', {
    active: { booleanValue: true },
    name: stringValue('Membership Pro'),
    metadata: { mapValue: { fields: { firebaseRole: stringValue('pro') } } },
  });

  const calls = [];

  const fetchImpl = async url => {
    const requestUrl = String(url);
    calls.push(requestUrl);

    if (requestUrl.includes('/products?') && !requestUrl.includes('pageToken=')) {
      return jsonResponse({ documents: [basicProduct], nextPageToken: 'next' });
    }

    if (requestUrl.includes('/products?') && requestUrl.includes('pageToken=next')) {
      return jsonResponse({ documents: [proProduct] });
    }

    if (requestUrl.includes('/products/membership/prices')) {
      return jsonResponse({ documents: [priceDocument('price_basic_monthly', 'basic')] });
    }

    if (requestUrl.includes('/products/membership-pro/prices')) {
      return jsonResponse({ documents: [priceDocument('price_pro_monthly', 'pro')] });
    }

    throw new Error(`Unexpected request ${requestUrl}`);
  };

  const products = await fetchPublicPricingProducts(fetchImpl);

  assert.equal(products.length, 2);
  assert.equal(calls.length, 4);
  assert.doesNotThrow(() => buildPublicPricingSnapshot(products, '2026-09-04T00:00:00.000Z'));
});

function jsonResponse(body) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  };
}
