require('dotenv').config();
const http = require('http');
const fs = require('node:fs');
const path = require('node:path');
const { createUser, createAccount, login, updateProfile, getBearerToken, getUser } = require('./auth/auth');
const { createCommerce } = require('./commerce/commerce');
const { handleMcp } = require('./mcp/server');
const { createGenie } = require('./agent/genie');

const commerce = createCommerce();
const genie = createGenie(commerce);
function send(res, status, value) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(value));
}

async function body(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  try {
    const parsed = JSON.parse(text || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type' });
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
      try { return send(res, 200, login(input)); }
      catch (error) { return send(res, 401, { error: error.message }); }
    }

    const token = getBearerToken(req);
    const user = getUser(token);
    if (!user) return send(res, 401, { error: 'Bearer token required' });
    if (route === '/api/profile' && req.method === 'GET') return send(res, 200, user);
    if (route === '/api/profile' && req.method === 'PUT') {
      try { return send(res, 200, updateProfile(token, input)); }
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
    if (route === '/mcp') {
      const response = handleMcp(input, commerce, user, token);
      if (response.body === null) { res.writeHead(response.status); return res.end(); }
      return send(res, response.status, response.body);
    }
    if (route === '/api/genie' && req.method === 'POST') {
      if (typeof input.message !== 'string') return send(res, 400, { error: 'message must be a string' });
      return send(res, 200, await genie.reply(input.message, user, token));
    }
    return send(res, 404, { error: 'Not found' });
  } catch (error) {
    return send(res, 500, { error: 'Request failed' });
  }
});

if (require.main === module) server.listen(process.env.PORT || 3000, () => console.log(`Twiggy API listening on ${process.env.PORT || 3000}`));
module.exports = { server };
