const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createGenie } = require('../src/agent/genie');
const { createCommerce } = require('../src/commerce/commerce');

function setup() {
  const commerce = createCommerce();
  const genie = createGenie(commerce);
  const token = `test-${Math.random()}`;
  const profile = { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500, address: null };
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
