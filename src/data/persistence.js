const fs = require('node:fs');
const path = require('node:path');

const storagePath = process.env.TWIGGY_DATA_FILE || path.resolve(__dirname, '../../data/twiggy-store.json');
const emptyState = () => ({ users: [], accounts: [], carts: [], orders: [], confirmations: [] });

function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
    return { ...emptyState(), ...saved };
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Could not read persistent store: ${error.message}`);
    return emptyState();
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(storagePath), { recursive: true });
  const temporaryPath = `${storagePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(temporaryPath, storagePath);
}

module.exports = { loadState, saveState, storagePath };
