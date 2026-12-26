const crypto = require('node:crypto');
const { loadState, saveState } = require('../data/persistence');

const state = loadState();
const users = new Map(state.users);
const accountsByEmail = new Map(state.accounts);
const validDiets = new Set(['veg', 'nonveg', 'jain', 'eggetarian']);
const validCities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const allergenAliases = new Map([
  ['peanut', 'peanut'], ['peanuts', 'peanut'], ['groundnut', 'peanut'], ['groundnuts', 'peanut'],
  ['tree nut', 'tree_nut'], ['tree nuts', 'tree_nut'], ['tree_nut', 'tree_nut'], ['treenut', 'tree_nut'],
  ['gluten', 'gluten'], ['wheat', 'gluten'], ['dairy', 'dairy'], ['milk', 'dairy'],
  ['shellfish', 'shellfish'], ['soy', 'soy'], ['soya', 'soy'], ['egg', 'egg'], ['eggs', 'egg'],
]);

function normalizeAllergens(value) {
  if (value == null || value === '') return [];
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : null;
  if (!items) throw new Error('allergens must be a list or comma-separated string');
  return [...new Set(items.map((item) => {
    const key = String(item).trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
    const canonical = allergenAliases.get(key);
    if (!canonical) throw new Error(`Unknown allergen: ${String(item).trim()}`);
    return canonical;
  }))];
}

function persist() {
  saveState({ ...loadState(), users: [...users.entries()], accounts: [...accountsByEmail.entries()] });
}

function normalizeProfile(input = {}) {
  // Credentials belong to the account record, never to the user profile or API response.
  const { password, ...profileInput } = input;
  const diet = String(input.diet || 'veg').toLowerCase();
  if (!validDiets.has(diet)) throw new Error('diet must be veg, nonveg, jain, or eggetarian');
  if (input.city != null && typeof input.city !== 'string') throw new Error('city must be a city name');
  const cityInput = String(input.city || 'Bengaluru').trim();
  const city = validCities.find((value) => value.toLowerCase() === cityInput.toLowerCase());
  if (!city) throw new Error(`city must be one of: ${validCities.join(', ')}`);
  return {
    ...profileInput,
    diet,
    allergens: normalizeAllergens(input.allergens),
    city,
    budget: Number.isFinite(Number(input.budget)) ? Number(input.budget) : 500,
    address: input.address || null,
  };
}

function issueToken(profile) {
  const token = crypto.randomBytes(24).toString('hex');
  users.set(token, profile);
  persist();
  return token;
}

function createUser(profileInput) {
  const profile = normalizeProfile(profileInput);
  return { token: issueToken(profile), profile };
}

function createAccount(input = {}) {
  const email = String(input.email || '').trim().toLowerCase();
  const password = String(input.password || '');
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) throw new Error('A valid email is required');
  if (password.length < 8) throw new Error('Password must be at least 8 characters');
  if (accountsByEmail.has(email)) throw new Error('An account with this email already exists');

  const profile = normalizeProfile(input);
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');
  accountsByEmail.set(email, { salt, passwordHash, profile });
  persist();
  return { token: issueToken(profile), profile };
}

function login(input = {}) {
  const email = String(input.email || '').trim().toLowerCase();
  const account = accountsByEmail.get(email);
  if (!account) throw new Error('Email or password is incorrect');
  const candidate = crypto.scryptSync(String(input.password || ''), account.salt, 64);
  const expected = Buffer.from(account.passwordHash, 'hex');
  if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate, expected)) {
    throw new Error('Email or password is incorrect');
  }
  return { token: issueToken(account.profile), profile: account.profile };
}

function updateProfile(token, updates = {}) {
  const current = users.get(token);
  if (!current) throw new Error('User not found');
  const updated = normalizeProfile({ ...current, ...updates });
  users.set(token, updated);
  for (const account of accountsByEmail.values()) {
    if (account.profile === current) account.profile = updated;
  }
  persist();
  return updated;
}

function getBearerToken(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function getUser(token) {
  return users.get(token);
}

module.exports = { createUser, createAccount, login, updateProfile, getBearerToken, getUser, normalizeAllergens };
