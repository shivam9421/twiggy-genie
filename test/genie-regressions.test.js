const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const testStore = path.join(os.tmpdir(), `twiggy-test-${process.pid}-${Date.now()}.json`);
process.env.TWIGGY_DATA_FILE = testStore;
process.on('exit', () => { try { fs.rmSync(testStore, { force: true }); } catch {} });
const { createGenie } = require('../src/agent/genie');
const { createCommerce } = require('../src/commerce/commerce');
const { handleMcp } = require('../src/mcp/server');
const { createUser } = require('../src/auth/auth');

function setup() {
  const commerce = createCommerce();
  const genie = createGenie(commerce);
  const profile = { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500, address: null };
  const { token } = createUser(profile);
  return { commerce, genie, token, profile };
}

async function chooseFirst(genie, profile, token, query) {
  const found = await genie.reply(query, profile, token);
  assert.ok(found.options?.length, `expected options for ${query}`);
  return genie.reply('1', profile, token);
}

test('yes please confirms adding the selected dish and returns cart preview', async () => {
  const { genie, profile, token } = setup();
  await chooseFirst(genie, profile, token, 'dosa under 500');
  const result = await genie.reply('yes please', profile, token);
  assert.ok(result.preview, result.reply);
});

test('haan kar do confirms adding the selected dish and returns cart preview', async () => {
  const { genie, profile, token } = setup();
  await chooseFirst(genie, profile, token, 'dosa under 500');
  const result = await genie.reply('haan kar do', profile, token);
  assert.ok(result.preview, result.reply);
});

test('punctuated yes and Hindi add confirmation return cart preview', async () => {
  for (const phrase of ['yes, please', 'haan add karo']) {
    const { genie, profile, token } = setup();
    await chooseFirst(genie, profile, token, 'dosa under 500');
    const result = await genie.reply(phrase, profile, token);
    assert.ok(result.preview, `${phrase}: ${result.reply}`);
  }
});

test('punctuated no thanks cancels pending add', async () => {
  const { genie, profile, token } = setup();
  await chooseFirst(genie, profile, token, 'dosa under 500');
  const result = await genie.reply('no, thanks', profile, token);
  assert.match(result.reply, /order place nahi kiya/i);
});

test('no thanks cancels the pending add without starting a search', async () => {
  const { genie, profile, token } = setup();
  await chooseFirst(genie, profile, token, 'dosa under 500');
  const result = await genie.reply('no thanks', profile, token);
  assert.match(result.reply, /order place nahi kiya/i);
  assert.equal(result.options, undefined);
});

test('nahi chahiye clears a declined large order from cart', async () => {
  const { commerce, genie, profile, token } = setup();
  const found = await genie.reply('dosa under 500', profile, token);
  assert.ok(found.options?.length);
  await genie.reply('1', profile, token);
  await genie.reply('make it 10', profile, token);
  const largePreview = await genie.reply('haan', profile, token);
  assert.match(largePreview.reply, /₹2,000 se zyada/i);
  const declined = await genie.reply('nahi chahiye', profile, token);
  assert.match(declined.reply, /cancel|cart/i);
  assert.equal(commerce.run('view_cart', {}, profile, token).total, 0);
});

test('Genie can proceed with a large order only after its explicit yes', async () => {
  const { genie, profile, token } = setup();
  await chooseFirst(genie, profile, token, 'dosa under 500');
  await genie.reply('make it 10', profile, token);
  const challenge = await genie.reply('haan', profile, token);
  assert.match(challenge.reply, /₹2,000 se zyada/i);
  const approvedPreview = await genie.reply('haan, please', profile, token);
  assert.ok(approvedPreview.preview?.confirmation_id);
  const order = await genie.reply('yes, please', profile, token);
  assert.equal(order.order?.status, 'PLACED');
});

test('no peanuts is not treated as a cancellation', async () => {
  const { genie, profile, token } = setup();
  const result = await genie.reply('no peanuts, spicy food under 300', profile, token);
  assert.ok(result.options?.length || /safe option/i.test(result.reply));
});

test('within 30 minutes constrains ETA rather than price', async () => {
  const { genie, profile, token } = setup();
  const result = await genie.reply('food within 30 minutes', profile, token);
  assert.ok(result.options?.length);
  assert.ok(result.options.every((item) => item.eta.minutes <= 30));
});

test('dosa under 500 returns several matching choices', async () => {
  const { genie, profile, token } = setup();
  const result = await genie.reply('dosa under 500', profile, token);
  assert.ok(result.options?.length >= 2, `got ${result.options?.length || 0} options`);
});

test('order 3 paneer biryanis keeps the requested quantity', async () => {
  const { genie, profile, token } = setup();
  profile.city = 'Hyderabad';
  const result = await genie.reply('order 3 paneer biryanis', profile, token);
  assert.ok(result.options?.length, result.reply);
  const selected = await genie.reply('1', profile, token);
  assert.equal(selected.suggestion?.quantity, 3);
});

test('peanut free lunch is a food search, not an allergen question', async () => {
  const { genie, profile, token } = setup();
  const result = await genie.reply('peanut free lunch under 500', profile, token);
  assert.equal(/Kis dish ke baare mein/i.test(result.reply), false);
  assert.ok(result.options?.length);
  assert.ok(result.options.every((item) => !item.dish.allergens.includes('peanut')));
});

test('P0 allergen wording variants filter the complete result list', async () => {
  const cases = [
    ['nut free lunch', ['peanut', 'tree_nut']],
    ['bina peanut ke khana dikhao', ['peanut']],
    ['I cant eat peanuts, show food', ['peanut']],
    ['peanut nahi chahiye, spicy food', ['peanut']],
    ['lactose free dinner', ['dairy']],
  ];
  for (const [query, excluded] of cases) {
    const { genie, profile, token } = setup();
    const first = await genie.reply(query, profile, token);
    if (!first.options?.length) continue;
    const full = await genie.reply('poori list', profile, token);
    assert.ok((full.options || []).every((item) => excluded.every((allergen) => !item.dish.allergens.includes(allergen))), `${query} returned an excluded allergen`);
  }
});

test('allergen safety preference survives cancelling and starting another search', async () => {
  const { genie, profile, token } = setup();
  await genie.reply('peanut free lunch', profile, token);
  await genie.reply('cancel', profile, token);
  const next = await genie.reply('show spicy food', profile, token);
  assert.ok(next.options?.length);
  const full = await genie.reply('poori list', profile, token);
  assert.ok((full.options || []).every((item) => !item.dish.allergens.includes('peanut')));
});

test('explicit allergy statement is saved to the user profile', async () => {
  const { genie, profile, token } = setup();
  await genie.reply('I cant eat peanuts, show food', profile, token);
  const { getUser } = require('../src/auth/auth');
  assert.deepEqual(getUser(token).allergens, ['peanut']);
});

test('allergen questions preserve question punctuation and answer for the selected dish', async () => {
  for (const question of ['does this have dairy?', 'peanut hai kya?', 'is there gluten in it?']) {
    const { genie, profile, token } = setup();
    await chooseFirst(genie, profile, token, 'dosa under 500');
    const answer = await genie.reply(question, profile, token);
    assert.match(answer.reply, /dataset allergen record/i, `${question}: ${answer.reply}`);
    assert.equal(answer.options, undefined);
  }
});

test('allergen exclusions cover both word orders across every matching result', async () => {
  const phrases = [
    ['peanut', 'peanut free lunch', 'lunch without peanuts'],
    ['gluten', 'gluten free food', 'food without gluten'],
    ['dairy', 'dairy-free dinner', 'dinner without dairy'],
    ['shellfish', 'shellfish-free lunch', 'lunch without shellfish'],
    ['soy', 'soy-free meal', 'meal without soy'],
    ['egg', 'egg-free meal', 'meal without eggs'],
    ['tree_nut', 'tree nut free lunch', 'lunch without tree nuts'],
  ];
  for (const [allergen, ...queries] of phrases) {
    for (const query of queries) {
      const { genie, profile, token } = setup();
      const first = await genie.reply(query, profile, token);
      if (!first.options?.length) continue;
      const full = await genie.reply('poori list', profile, token);
      assert.ok((full.options || []).every((item) => !item.dish.allergens.includes(allergen)), `${query} returned ${allergen}`);
    }
  }
});

test('allergic-to phrasing filters the allergen from the complete list', async () => {
  const { genie, profile, token } = setup();
  const first = await genie.reply('I am allergic to peanuts, spicy food', profile, token);
  assert.equal(/Kis dish ke baare mein/i.test(first.reply), false);
  const full = await genie.reply('poori list', profile, token);
  assert.ok((full.options || []).every((item) => !item.dish.allergens.includes('peanut')));
});

test('MCP allergen exclusion normalizes aliases and rejects unknown values', () => {
  const { commerce, profile, token } = setup();
  const results = commerce.run('search_restaurants', { city: profile.city, exclude_allergens: ['peanuts'], limit: 30 }, profile, token);
  assert.ok(results.every((item) => !item.dish.allergens.includes('peanut')));
  assert.throws(() => commerce.run('search_restaurants', { exclude_allergens: ['mystery dust'] }, profile, token), /Unknown allergen/i);
});

test('external MCP cannot self-approve an order above ₹2,000', () => {
  const { commerce, profile, token } = setup();
  commerce.run('add_to_cart', { dish_id: 'D0001', quantity: 10 }, profile, token);
  const result = handleMcp({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'preview_order', arguments: { confirm_large_order: true } } }, commerce, profile, token);
  const preview = result.body.result.structuredContent;
  assert.equal(preview.requires_large_order_confirmation, true);
  assert.equal(preview.confirmation_id, undefined);
});

test('malformed non-string Genie message returns an error response without crashing', async () => {
  const { server } = require('../src/server');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/eval/token`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }),
    });
    const { token } = await response.json();
    const badCity = await fetch(`http://127.0.0.1:${server.address().port}/api/profile`, {
      method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ city: { toString: 1 } }),
    });
    assert.equal(badCity.status, 400);
    const search = await fetch(`http://127.0.0.1:${server.address().port}/api/search?city=Bengaluru`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(search.status, 200);
    const malformed = await fetch(`http://127.0.0.1:${server.address().port}/api/genie`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: { toString: 1 } }),
    });
    assert.equal(malformed.status, 400);
    assert.match((await malformed.json()).error, /message must be a string/i);
  } finally {
    server.close();
    await once(server, 'close');
  }
});
