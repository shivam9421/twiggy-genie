const rules = [
  ['Desserts', /gulab jamun|rasmalai|custard|kheer|halwa|ice cream|brownie|cake|sweet/],
  ['Street Food & Chaat', /chaat|pani puri|golgappa|vada pav|bhel|samosa|kachori|roll/],
  ['Rice & Biryani', /biryani|fried rice|pulao|jeera rice|lemon rice/],
  ['South Indian Breakfast', /dosa|idli|medu vada|upma|uttapam/],
  ['Healthy Meals & Salads', /salad|sprout|quinoa|oats/],
  ['Seafood', /fish|prawn|shrimp|crab|seafood/],
  ['Chinese', /noodle|manchurian|schezwan|hakka/],
  ['North Indian', /paneer|dal|naan|roti|paratha|thali|chole|butter chicken/],
];

function categoryFor(dish, restaurant) {
  const name = String(dish?.name || '').toLowerCase();
  const match = rules.find(([, pattern]) => pattern.test(name));
  if (match) return match[0];
  const cuisine = String(restaurant?.cuisine || '').toLowerCase();
  if (cuisine.includes('chinese')) return 'Chinese';
  if (cuisine.includes('south indian')) return 'South Indian';
  if (cuisine.includes('biryani')) return 'Rice & Biryani';
  return 'Other';
}

module.exports = { categoryFor, categories: rules.map(([name]) => name) };
