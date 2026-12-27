const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const storagePath = process.env.TWIGGY_DATA_FILE || path.resolve(__dirname, '../../data/twiggy-store.sqlite');
const legacyJsonPath = path.resolve(__dirname, '../../data/twiggy-store.json');
const emptyState = () => ({ users: [], accounts: [], sessions: [], carts: [], orders: [], confirmations: [], favorites: [] });
let database;

function openDatabase() {
  if (database) return database;
  fs.mkdirSync(path.dirname(storagePath), { recursive: true });
  database = new DatabaseSync(storagePath);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS app_users (token TEXT PRIMARY KEY, profile_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts (email TEXT PRIMARY KEY, account_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS carts (user_id TEXT PRIMARY KEY, cart_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, token TEXT NOT NULL, user_id TEXT, order_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS confirmations (id TEXT PRIMARY KEY, token TEXT NOT NULL, confirmation_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS favorites (token TEXT NOT NULL, item_id TEXT NOT NULL, item_type TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(token, item_id, item_type));
  `);
  const orderColumns = new Set(database.prepare('PRAGMA table_info(orders)').all().map((row) => row.name));
  if (!orderColumns.has('user_id')) database.exec('ALTER TABLE orders ADD COLUMN user_id TEXT');
  const cartColumns = new Set(database.prepare('PRAGMA table_info(carts)').all().map((row) => row.name));
  if (cartColumns.has('token') && !cartColumns.has('user_id')) {
    const usersByToken = new Map(database.prepare('SELECT token, profile_json FROM app_users').all().map((row) => {
      const profile = JSON.parse(row.profile_json);
      return [row.token, profile.user_id || row.token];
    }));
    const legacyCarts = database.prepare('SELECT token, cart_json FROM carts').all();
    database.exec('DROP TABLE carts');
    database.exec('CREATE TABLE carts (user_id TEXT PRIMARY KEY, cart_json TEXT NOT NULL)');
    const putMigratedCart = database.prepare('INSERT INTO carts(user_id, cart_json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET cart_json = excluded.cart_json');
    for (const row of legacyCarts) putMigratedCart.run(usersByToken.get(row.token) || row.token, row.cart_json);
  }
  const favoriteColumns = new Set(database.prepare('PRAGMA table_info(favorites)').all().map((row) => row.name));
  if (!favoriteColumns.has('user_id')) database.exec('ALTER TABLE favorites ADD COLUMN user_id TEXT');
  const hasUsers = database.prepare('SELECT 1 AS present FROM app_users LIMIT 1').get();
  if (!hasUsers) {
    const legacyPath = storagePath === path.resolve(__dirname, '../../data/twiggy-store.sqlite') ? legacyJsonPath : null;
    if (legacyPath && fs.existsSync(legacyPath)) {
      try {
        const legacy = JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
        if (!Array.isArray(legacy.sessions)) {
          const ttl = Math.max(1_000, Number(process.env.TWIGGY_TOKEN_TTL_MS) || 86_400_000);
          legacy.sessions = (legacy.users || []).map(([token]) => [token, Date.now() + ttl]);
        }
        writeState(legacy);
      }
      catch (error) { console.error('Could not migrate legacy JSON store:', error.message); }
    }
  }
  return database;
}

function readState() {
  const db = database;
  const state = emptyState();
  state.users = db.prepare('SELECT token, profile_json FROM app_users').all().map((row) => [row.token, JSON.parse(row.profile_json)]);
  state.accounts = db.prepare('SELECT email, account_json FROM accounts').all().map((row) => [row.email, JSON.parse(row.account_json)]);
  state.sessions = db.prepare('SELECT token, expires_at FROM sessions').all().map((row) => [row.token, row.expires_at]);
  state.carts = db.prepare('SELECT user_id, cart_json FROM carts').all().map((row) => [row.user_id, JSON.parse(row.cart_json)]);
  state.orders = db.prepare('SELECT id, order_json FROM orders').all().map((row) => [row.id, JSON.parse(row.order_json)]);
  state.confirmations = db.prepare('SELECT id, confirmation_json FROM confirmations').all().map((row) => [row.id, JSON.parse(row.confirmation_json)]);
  const favoriteRows = db.prepare('SELECT token, user_id, item_id, item_type, created_at FROM favorites').all();
  const favoriteGroups = new Map();
  for (const row of favoriteRows) {
    const ownerId = row.user_id || row.token;
    if (!favoriteGroups.has(ownerId)) favoriteGroups.set(ownerId, []);
    favoriteGroups.get(ownerId).push({ item_id: row.item_id, item_type: row.item_type, created_at: row.created_at });
  }
  state.favorites = [...favoriteGroups.entries()];
  return state;
}

function writeState(state) {
  const db = database;
  const normalized = { ...emptyState(), ...state };
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of ['app_users', 'accounts', 'sessions', 'carts', 'orders', 'confirmations', 'favorites']) db.exec(`DELETE FROM ${table}`);
    const putUser = db.prepare('INSERT INTO app_users(token, profile_json) VALUES (?, ?)');
    for (const [token, profile] of normalized.users) putUser.run(token, JSON.stringify(profile));
    const putAccount = db.prepare('INSERT INTO accounts(email, account_json) VALUES (?, ?)');
    for (const [email, account] of normalized.accounts) putAccount.run(email, JSON.stringify(account));
    const putSession = db.prepare('INSERT INTO sessions(token, expires_at) VALUES (?, ?)');
    for (const [token, expiresAt] of normalized.sessions) putSession.run(token, expiresAt);
    const putCart = db.prepare('INSERT INTO carts(user_id, cart_json) VALUES (?, ?)');
    for (const [userId, cart] of normalized.carts) putCart.run(userId, JSON.stringify(cart));
    const putOrder = db.prepare('INSERT INTO orders(id, token, user_id, order_json) VALUES (?, ?, ?, ?)');
    for (const [id, order] of normalized.orders) putOrder.run(id, order.token || '', order.user_id || null, JSON.stringify(order));
    const putConfirmation = db.prepare('INSERT INTO confirmations(id, token, confirmation_json) VALUES (?, ?, ?)');
    for (const [id, confirmation] of normalized.confirmations) putConfirmation.run(id, confirmation.token, JSON.stringify(confirmation));
    const putFavorite = db.prepare('INSERT INTO favorites(token, item_id, item_type, created_at, user_id) VALUES (?, ?, ?, ?, ?)');
    for (const [userId, items] of normalized.favorites) for (const favorite of (Array.isArray(items) ? items : [items])) putFavorite.run(userId, favorite.item_id, favorite.item_type, favorite.created_at, userId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function loadState() {
  openDatabase();
  return readState();
}

function saveState(state) {
  openDatabase();
  writeState(state);
}

module.exports = { loadState, saveState, storagePath };
