require('dotenv').config();
const http = require('http');
const fs = require('node:fs');
const path = require('node:path');
const { createUser, createAccount, login, updateProfile, getBearerToken, getUser, revokeToken } = require('./auth/auth');
const { createCommerce } = require('./commerce/commerce');
const { handleMcp } = require('./mcp/server');
const { createGenie } = require('./agent/genie');

const commerce = createCommerce();
const genie = createGenie(commerce);
const loginAttempts = new Map();
const loginWindowMs = 15 * 60_000;
const loginLimit = 5;
const allowedOrigins = new Set((process.env.TWIGGY_ALLOWED_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000,http://localhost:6274,http://127.0.0.1:6274').split(',').map((value) => value.trim()).filter(Boolean));
function send(res, status, value) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

async function body(req) {
  let text = '';
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw Object.assign(new Error('Request body is too large'), { status: 413 });
    text += chunk;
  }
  try {
    const parsed = JSON.parse(text || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) return send(res, 403, { error: 'Origin is not allowed' });
    if (origin) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS' });
      return res.end();
    }
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;
    const input = await body(req);

    if (route === '/' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(__dirname, '../public/index.html')));
    }
    if (route === '/api/eval/token' && req.method === 'POST') {
      try { const { token } = createUser(input); return send(res, 200, { token }); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (route === '/api/auth/signup' && req.method === 'POST') {
      try { return send(res, 201, createAccount(input)); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (route === '/api/auth/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress || 'unknown';
      const attempts = loginAttempts.get(ip) || [];
      const recent = attempts.filter((time) => Date.now() - time < loginWindowMs);
      if (recent.length >= loginLimit) {
        loginAttempts.set(ip, recent);
        res.setHeader('retry-after', String(Math.ceil((loginWindowMs - (Date.now() - recent[0])) / 1000)));
        return send(res, 429, { error: 'Too many login attempts. Try again later.' });
      }
      recent.push(Date.now());
      loginAttempts.set(ip, recent);
      try {
        const result = login(input);
        loginAttempts.delete(ip);
        return send(res, 200, result);
      }
      catch (error) { return send(res, 401, { error: error.message }); }
    }

    const token = getBearerToken(req);
    const user = getUser(token);
    if (!user) return send(res, 401, { error: 'Bearer token required' });
    if (route === '/api/auth/logout' && req.method === 'POST') {
      revokeToken(token);
      return send(res, 200, { logged_out: true });
    }
    if (route === '/api/profile' && req.method === 'GET') return send(res, 200, user);
    if (route === '/api/profile' && req.method === 'PUT') {
      try { return send(res, 200, updateProfile(token, input)); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (route === '/api/cart' && req.method === 'GET') return send(res, 200, commerce.run('view_cart', {}, user, token));
    if (route === '/api/cart' && req.method === 'DELETE') return send(res, 200, commerce.run('clear_cart', {}, user, token));
    if (route === '/api/cart/items' && req.method === 'POST') {
      try { commerce.run('add_to_cart', input, user, token); return send(res, 200, commerce.run('view_cart', {}, user, token)); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (route.startsWith('/api/cart/items/') && req.method === 'PATCH') {
      const dishId = decodeURIComponent(route.slice('/api/cart/items/'.length));
      try { return send(res, 200, commerce.run('update_cart_item', { ...input, dish_id: dishId }, user, token)); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (route.startsWith('/api/cart/items/') && req.method === 'DELETE') {
      const dishId = decodeURIComponent(route.slice('/api/cart/items/'.length));
      try { return send(res, 200, commerce.run('remove_from_cart', { dish_id: dishId }, user, token)); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (route === '/api/orders' && req.method === 'GET') return send(res, 200, commerce.run('list_orders', {}, user, token));
    if (route === '/api/home' && req.method === 'GET') {
      const orders = commerce.run('list_orders', {}, user, token);
      const delivered = orders.filter((order) => order.status === 'DELIVERED');
      const counts = new Map();
      for (const order of delivered) for (const item of order.items) {
        const current = counts.get(item.dish_id) || { count: 0, last: 0, restaurant_id: item.restaurant_id, order_id: order.id };
        current.count += item.quantity;
        if (order.created >= current.last) { current.last = order.created; current.order_id = order.id; }
        counts.set(item.dish_id, current);
      }
      const catalog = require('./data/catalog');
      const categoryFor = require('./data/category-rules').categoryFor;
      const repeat = [...counts.entries()].sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last).slice(0, 8).map(([dish_id, stats]) => {
        const dish = catalog.dishesById.get(dish_id); const restaurant = catalog.restaurantsById.get(stats.restaurant_id);
        return dish && restaurant ? { dish_id, count: stats.count, restaurant_id: stats.restaurant_id, order_id: stats.order_id, dish: { ...dish, display_category: categoryFor(dish, restaurant), image: { url: null, alt: `${dish.name} photo unavailable`, type: 'placeholder', attribution: null } }, restaurant } : null;
      }).filter(Boolean);
      const restaurants = catalog.restaurants.filter((restaurant) => restaurant.city === user.city && restaurant.is_open);
      const categories = require('./data/category-rules').categories;
      return send(res, 200, { city: user.city, address: user.address, sections: { order_again: repeat, frequently_ordered: repeat.filter((item) => item.count >= 2), popular_near_you: [], categories, restaurants }, personalization_status: delivered.length ? 'returning_user' : 'new_user' });
    }
    if (route === '/api/favorites' && req.method === 'GET') return send(res, 200, commerce.run('favorites', {}, user, token));
    if (route === '/api/favorites' && req.method === 'POST') {
      try { return send(res, 200, commerce.run('favorite_add', input, user, token)); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (route.startsWith('/api/favorites/') && req.method === 'DELETE') return send(res, 200, commerce.run('favorite_remove', { item_id: decodeURIComponent(route.slice('/api/favorites/'.length)) }, user, token));
    if (route.startsWith('/api/orders/') && route.endsWith('/reorder') && req.method === 'POST') {
      try { return send(res, 200, commerce.run('reorder', { order_id: route.split('/')[3] }, user, token)); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (route.startsWith('/api/orders/') && route.endsWith('/cancel') && req.method === 'POST') {
      const orderId = route.split('/')[3];
      try { return send(res, 200, commerce.run('cancel_order', { order_id: orderId }, user, token)); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (route.startsWith('/api/eval/orders/') && route.endsWith('/advance') && req.method === 'POST') {
      try { return send(res, 200, commerce.advanceOrder(route.split('/')[4], token)); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (route === '/api/search' && req.method === 'GET') {
      const args = Object.fromEntries(url.searchParams);
      return send(res, 200, commerce.run('search_restaurants', args, user, token));
    }
    if (route === '/api/dishes' && req.method === 'GET') {
      const args = Object.fromEntries(url.searchParams);
      args.search_text = args.q;
      args.max_price ||= user.budget;
      args.city ||= user.city;
      return send(res, 200, commerce.run('search_restaurants', args, user, token));
    }
    if (route.startsWith('/api/dishes/') && req.method === 'GET') {
      const dishId = route.split('/')[3];
      const dish = require('./data/catalog').dishesById.get(dishId);
      if (!dish) return send(res, 404, { error: 'Dish not found' });
      const restaurant = require('./data/catalog').restaurantsById.get(dish.restaurant_id);
      const menu = commerce.run('get_menu', { restaurant_id: restaurant.id }, user, token);
      const menuDish = menu.dishes.find((item) => item.id === dishId);
      return send(res, 200, { ...dish, display_category: require('./data/category-rules').categoryFor(dish, restaurant), restaurant, eligible: Boolean(menuDish?.eligible), image: { url: null, alt: `${dish.name} photo unavailable`, type: 'placeholder', attribution: null } });
    }
    if (route === '/mcp') {
      const response = handleMcp(input, commerce, user, token);
      if (response.body === null) { res.writeHead(response.status); return res.end(); }
      return send(res, response.status, response.body);
    }
    if (route === '/api/genie' && req.method === 'POST') {
      if (typeof input.message !== 'string') return send(res, 400, { error: 'message must be a string' });
      const previousAllergens = JSON.stringify(user.allergens || []);
      const answer = await genie.reply(input.message, user, token);
      const updatedUser = getUser(token);
      if (JSON.stringify(updatedUser?.allergens || []) !== previousAllergens) {
        return send(res, 200, { ...answer, profile_updated: true, profile: updatedUser });
      }
      return send(res, 200, answer);
    }
    return send(res, 404, { error: 'Not found' });
  } catch (error) {
    console.error('HTTP request failed', req.method, req.url, error.stack || error);
    return send(res, error.status || 500, { error: error.status === 413 ? error.message : 'Request failed' });
  }
});

if (require.main === module) server.listen(process.env.PORT || 3000, () => console.log(`Twiggy API listening on ${process.env.PORT || 3000}`));
module.exports = { server };
