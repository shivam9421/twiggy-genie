const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const testStore = path.join(os.tmpdir(), `twiggy-test-${process.pid}-${Date.now()}.json`);
process.env.TWIGGY_DATA_FILE = testStore;
process.on('exit', () => { for (const suffix of ['', '-wal', '-shm']) { try { fs.rmSync(`${testStore}${suffix}`, { force: true }); } catch {} } });
const { createGenie } = require('../src/agent/genie');
const { createCommerce } = require('../src/commerce/commerce');
const { handleMcp } = require('../src/mcp/server');
const { createUser } = require('../src/auth/auth');
const { categoryFor } = require('../src/data/category-rules');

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

test('negated and another person’s allergy are not saved as the user profile allergy', async () => {
  for (const message of ['I am not allergic to peanuts, show spicy food', 'My friend is allergic to peanuts, show spicy food']) {
    const { genie, profile, token } = setup();
    await genie.reply(message, profile, token);
    const { getUser } = require('../src/auth/auth');
    assert.deepEqual(getUser(token).allergens, [], message);
  }
});

test('wanting an allergen is not treated as an allergy avoidance', async () => {
  const baseline = setup();
  const wants = setup();
  await baseline.genie.reply('spicy food', baseline.profile, baseline.token);
  const result = await wants.genie.reply('I want spicy food with peanuts', wants.profile, wants.token);
  assert.ok(result.options?.length || /safe option/i.test(result.reply));
  const baselineFull = await baseline.genie.reply('poori list', baseline.profile, baseline.token);
  const wantsFull = await wants.genie.reply('poori list', wants.profile, wants.token);
  assert.deepEqual(wantsFull.options.map((item) => item.dish.id), baselineFull.options.map((item) => item.dish.id));
  const { getUser } = require('../src/auth/auth');
  assert.deepEqual(getUser(wants.token).allergens, []);
});

test('arbitrary profile allergies are saved but block unverified dish recommendations', async () => {
  const commerce = createCommerce();
  const genie = createGenie(commerce);
  const profile = { diet: 'veg', allergens: ['sesame'], city: 'Bengaluru', budget: 500 };
  const { token } = createUser(profile);
  const answer = await genie.reply('show dosa under 500', profile, token);
  assert.match(answer.reply, /sesame.*profile mein save hai.*Catalog is allergy ko verify nahi karta/i);
  assert.equal(answer.options, undefined);
  assert.throws(() => commerce.run('add_to_cart', { dish_id: 'D0001', quantity: 1 }, profile, token), /violates profile/i);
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

test('sessions expire and logout revokes the bearer token', async () => {
  const { createUser, getUser, revokeToken } = require('../src/auth/auth');
  const oldTtl = process.env.TWIGGY_TOKEN_TTL_MS;
  process.env.TWIGGY_TOKEN_TTL_MS = '1000';
  const { token } = createUser({ diet: 'veg', city: 'Bengaluru' });
  process.env.TWIGGY_TOKEN_TTL_MS = oldTtl;
  assert.ok(getUser(token));
  await new Promise((resolve) => setTimeout(resolve, 1050));
  assert.equal(getUser(token), undefined);
  const fresh = createUser({ diet: 'veg', city: 'Bengaluru' }).token;
  assert.equal(revokeToken(fresh), true);
  assert.equal(getUser(fresh), undefined);
});

test('search results rank globally before offset pagination', () => {
  const { commerce, profile, token } = setup();
  const first = commerce.run('search_restaurants', { city: profile.city, offset: 0, limit: 30 }, profile, token);
  const second = commerce.run('search_restaurants', { city: profile.city, offset: 30, limit: 30 }, profile, token);
  assert.ok(first.length > 0 && second.length > 0);
  const combined = [...first, ...second];
  assert.ok(combined.every((item, index) => index === 0 || combined[index - 1].eta.minutes <= item.eta.minutes));
});

test('search excludes restaurants outside their local open_hours', () => {
  const { commerce, profile, token } = setup();
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const minute = Number(parts.find((part) => part.type === 'hour').value) * 60 + Number(parts.find((part) => part.type === 'minute').value);
  const results = commerce.run('search_restaurants', { city: profile.city, limit: 30 }, profile, token);
  const { restaurants } = require('../src/data/catalog');
  for (const result of results) {
    const restaurant = restaurants.find((item) => item.id === result.restaurant.id);
    const match = restaurant.open_hours.match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
    const open = Number(match[1]) * 60 + Number(match[2]);
    const close = Number(match[3]) * 60 + Number(match[4]);
    assert.ok(open <= close ? minute >= open && minute < close : minute >= open || minute < close, restaurant.name);
  }
});

test('cart rejects dishes from a second restaurant', () => {
  const { commerce, profile, token } = setup();
  const { dishes } = require('../src/data/catalog');
  const first = dishes.find((dish) => dish.id === 'D0001');
  const second = dishes.find((dish) => dish.restaurant_id !== first.restaurant_id && dish.veg_type === 'veg');
  commerce.run('add_to_cart', { dish_id: first.id }, profile, token);
  assert.throws(() => commerce.run('add_to_cart', { dish_id: second.id }, profile, token), /one restaurant only/i);
});

test('favorites persist by user and derived categories do not mutate the source dataset', () => {
  const { commerce, profile, token } = setup();
  const source = require('../src/data/catalog').dishesById.get('D0001');
  const before = JSON.stringify(source);
  assert.equal(categoryFor(source, require('../src/data/catalog').restaurantsById.get(source.restaurant_id)), 'South Indian Breakfast');
  commerce.run('favorite_add', { item_id: source.id, item_type: 'dish' }, profile, token);
  assert.equal(commerce.run('favorites', {}, profile, token).length, 1);
  assert.equal(JSON.stringify(source), before);
});

test('external MCP cannot self-approve an order above ₹2,000', () => {
  const { commerce, profile, token } = setup();
  commerce.run('add_to_cart', { dish_id: 'D0001', quantity: 10 }, profile, token);
  const result = handleMcp({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'preview_order', arguments: { confirm_large_order: true } } }, commerce, profile, token);
  const preview = result.body.result.structuredContent;
  assert.equal(preview.requires_large_order_confirmation, true);
  assert.equal(preview.confirmation_id, undefined);
});

test('external MCP cannot place an order without trusted user approval', () => {
  const { commerce, profile, token } = setup();
  commerce.run('add_to_cart', { dish_id: 'D0001', quantity: 1 }, profile, token);
  const preview = handleMcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'preview_order', arguments: {} } }, commerce, profile, token).body.result.structuredContent;
  const result = handleMcp({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'place_order', arguments: { confirmation_id: preview.confirmation_id } } }, commerce, profile, token);
  assert.equal(result.body.result.isError, true);
  assert.match(result.body.result.content[0].text, /trusted user confirmation/i);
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
    const deniedOrigin = await fetch(`http://127.0.0.1:${server.address().port}/api/profile`, { headers: { authorization: `Bearer ${token}`, origin: 'https://not-allowed.example' } });
    assert.equal(deniedOrigin.status, 403);
    const tooLarge = await fetch(`http://127.0.0.1:${server.address().port}/api/genie`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ message: 'x'.repeat(1_000_100) }),
    });
    assert.equal(tooLarge.status, 413);
    const failedLogins = [];
    for (let index = 0; index < 6; index++) failedLogins.push(await fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'wrong@example.com', password: 'bad' }),
    }));
    assert.equal(failedLogins[5].status, 429);
    const badCity = await fetch(`http://127.0.0.1:${server.address().port}/api/profile`, {
      method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ city: { toString: 1 } }),
    });
    assert.equal(badCity.status, 400);
    const search = await fetch(`http://127.0.0.1:${server.address().port}/api/search?city=Bengaluru`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(search.status, 200);
    const allergyUpdate = await fetch(`http://127.0.0.1:${server.address().port}/api/genie`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: 'I am allergic to peanuts, show food' }),
    });
    const allergyResult = await allergyUpdate.json();
    assert.equal(allergyResult.profile_updated, true);
    assert.deepEqual(allergyResult.profile.allergens, ['peanut']);
    const malformed = await fetch(`http://127.0.0.1:${server.address().port}/api/genie`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: { toString: 1 } }),
    });
    assert.equal(malformed.status, 400);
    assert.match((await malformed.json()).error, /message must be a string/i);
    const loggedOut = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
    assert.equal(loggedOut.status, 200);
    const afterLogout = await fetch(`http://127.0.0.1:${server.address().port}/api/profile`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(afterLogout.status, 401);
  } finally {
    server.close();
    await once(server, 'close');
  }
});
