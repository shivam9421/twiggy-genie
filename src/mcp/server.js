const tools = [
  { name: 'search_restaurants', description: 'Search open restaurants and dishes by city, free-text, restaurant, cuisine, dish name, category, allergen exclusions, price, rating, spice, or delivery ETA, with optional pagination. Set browse_unverified_allergens only to display catalog matches when the user has a custom allergen the catalog cannot check; these matches are not safe to order.', inputSchema: { type: 'object', properties: { city: { type: 'string' }, search_text: { type: 'string' }, cuisine: { type: 'string' }, restaurant_name: { type: 'string' }, dish_name: { type: 'string' }, category: { type: 'string' }, exclude_allergens: { type: 'array', items: { type: 'string' } }, browse_unverified_allergens: { type: 'boolean' }, max_price: { type: 'number' }, min_rating: { type: 'number' }, max_eta: { type: 'number' }, min_spice: { type: 'number' }, max_spice: { type: 'number' }, veg: { type: 'boolean' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 30 } }, additionalProperties: false } },
  { name: 'get_menu', description: 'Get a restaurant menu with a per-dish profile eligibility flag.', inputSchema: { type: 'object', properties: { restaurant_id: { type: 'string' } }, required: ['restaurant_id'], additionalProperties: false } },
  { name: 'add_to_cart', description: 'Add a profile-safe dish to the authenticated user cart. Pass exclude_allergens from this request; those exclusions are stored with the cart item and checked again at checkout.', inputSchema: { type: 'object', properties: { dish_id: { type: 'string', minLength: 1 }, quantity: { type: 'integer', minimum: 1, maximum: 20 }, exclude_allergens: { type: 'array', items: { type: 'string', minLength: 1 } } }, required: ['dish_id'], additionalProperties: false } },
  { name: 'replace_cart', description: 'Replace one identified cart dish while preserving every other cart item. The replacement must remain compatible with the restaurant of the other items. Pass request-level exclude_allergens so they remain attached to the replacement item.', inputSchema: { type: 'object', properties: { old_dish_id: { type: 'string', minLength: 1 }, dish_id: { type: 'string', minLength: 1 }, quantity: { type: 'integer', minimum: 1, maximum: 20 }, exclude_allergens: { type: 'array', items: { type: 'string', minLength: 1 } } }, required: ['old_dish_id', 'dish_id'], additionalProperties: false } },
  { name: 'view_cart', description: 'View the authenticated user cart and total.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'remove_from_cart', description: 'Remove a dish from the authenticated user cart.', inputSchema: { type: 'object', properties: { dish_id: { type: 'string' } }, required: ['dish_id'], additionalProperties: false } },
  { name: 'clear_cart', description: 'Remove all items from the authenticated user cart.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'preview_order', description: 'Preview and snapshot the current cart. For totals above ₹2,000, returns an approval_id that must be sent to place_order after the user explicitly approves; that call returns a final confirmation_id, and a second place_order call with it places the order.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'place_order', description: 'Explicit user approval is a separate place_order call. For regular carts, send the confirmation_id from preview_order. For carts above ₹2,000, first send approval_id from preview_order to get a final confirmation_id, show the updated total/items to the user, then call again with that confirmation_id only after their second yes.', inputSchema: { type: 'object', properties: { confirmation_id: { type: 'string', minLength: 1 }, approval_id: { type: 'string', minLength: 1 } }, additionalProperties: false } },
  { name: 'track_order', description: 'Track one of the authenticated user orders.', inputSchema: { type: 'object', properties: { order_id: { type: 'string' } }, additionalProperties: false } },
  { name: 'cancel_order', description: 'Cancel an owned order while it is still cancellable.', inputSchema: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'], additionalProperties: false } },
];
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: true });
const string = { type: 'string' };
const integer = { type: 'integer' };
const number = { type: 'number' };
const dishOutput = object({ id: string, restaurant_id: string, name: string, veg_type: string, jain_friendly: { type: 'boolean' }, spice_level: number, allergens: { type: 'array', items: string }, price: number, prep_minutes: number, rating: number, eligible: { type: 'boolean' } }, ['id', 'name', 'price']);
const restaurantOutput = object({ id: string, name: string, city: string, cuisine: string, rating: number, is_open: { type: 'boolean' }, open_hours: string });
const itemOutput = object({ dish_id: string, restaurant_id: string, quantity: integer, price: number, exclude_allergens: { type: 'array', items: string }, dish: dishOutput });
for (const tool of tools) {
  const outputs = {
    search_restaurants: { type: 'array', items: object({ restaurant: restaurantOutput, dish: dishOutput, eta: object({ minutes: number, distance_km: number, travel_minutes: number, estimate: string }) }, ['restaurant', 'dish', 'eta']) },
    get_menu: object({ restaurant: restaurantOutput, dishes: { type: 'array', items: dishOutput } }, ['restaurant', 'dishes']),
    add_to_cart: { type: 'array', items: itemOutput },
    replace_cart: { type: 'array', items: itemOutput },
    view_cart: object({ items: { type: 'array', items: itemOutput }, total: number }, ['items', 'total']),
    remove_from_cart: object({ items: { type: 'array', items: itemOutput }, total: number }, ['items', 'total']),
    clear_cart: object({ items: { type: 'array', items: itemOutput }, total: number }, ['items', 'total']),
    preview_order: object({ confirmation_id: string, approval_id: string, requires_large_order_confirmation: { type: 'boolean' }, expires_in_seconds: integer, total: number, items: { type: 'array', items: itemOutput } }, ['total', 'items']),
    place_order: object({ id: string, status: string, confirmation_id: string, requires_final_confirmation: { type: 'boolean' }, total: number, items: { type: 'array', items: itemOutput }, eta_minutes: number, created: number }, []),
    track_order: object({ id: string, status: string, items: { type: 'array', items: itemOutput }, eta_minutes: number, created: number }, ['id', 'status']),
    cancel_order: object({ id: string, status: string, items: { type: 'array', items: itemOutput }, eta_minutes: number, created: number }, ['id', 'status']),
  };
  tool.outputSchema = outputs[tool.name];
}

function validateArguments(schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be a JSON object');
  const properties = schema.properties || {};
  if (schema.additionalProperties === false) {
    const unknown = Object.keys(args).find((key) => !Object.hasOwn(properties, key));
    if (unknown) throw new Error(`Unknown argument: ${unknown}`);
  }
  for (const key of schema.required || []) if (!Object.hasOwn(args, key)) throw new Error(`Missing required argument: ${key}`);
  for (const [key, value] of Object.entries(args)) {
    const rule = properties[key];
    if (!rule) continue;
    const ok = rule.type === 'string' ? typeof value === 'string'
      : rule.type === 'boolean' ? typeof value === 'boolean'
      : rule.type === 'array' ? Array.isArray(value)
      : rule.type === 'integer' ? Number.isInteger(value)
      : rule.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : false;
    if (!ok) throw new Error(`${key} must be ${rule.type}`);
    if (rule.type === 'string' && rule.minLength && value.length < rule.minLength) throw new Error(`${key} cannot be empty`);
    if (['integer', 'number'].includes(rule.type)) {
      if (rule.minimum != null && value < rule.minimum) throw new Error(`${key} must be at least ${rule.minimum}`);
      if (rule.maximum != null && value > rule.maximum) throw new Error(`${key} must be at most ${rule.maximum}`);
    }
    if (rule.type === 'array' && rule.items?.type === 'string' && !value.every((item) => typeof item === 'string' && item.length > 0)) throw new Error(`${key} must contain non-empty strings`);
  }
  if (Object.hasOwn(args, 'confirmation_id') && Object.hasOwn(args, 'approval_id')) throw new Error('Provide confirmation_id or approval_id, not both');
  if (schema === tools.find((tool) => tool.name === 'place_order')?.inputSchema && !args.confirmation_id && !args.approval_id) throw new Error('confirmation_id or approval_id is required');
}

function handleMcp(message, commerce, profile, token, context = {}) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return { status: 400, body: { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC request' } } };
  }
  if (message.method === 'initialize') {
    return { status: 200, body: { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'twiggy', version: '1.0.0' } } } };
  }
  if (message.method === 'notifications/initialized') return { status: 202, body: null };
  if (message.method === 'ping') return { status: 200, body: { jsonrpc: '2.0', id: message.id, result: {} } };
  if (message.method === 'tools/list') return { status: 200, body: { jsonrpc: '2.0', id: message.id, result: { tools } } };
  if (message.method === 'tools/call') {
    const name = message.params?.name;
    if (!tools.some((tool) => tool.name === name)) return { status: 200, body: { jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] } } };
    try {
      const args = message.params.arguments ?? {};
      validateArguments(tools.find((tool) => tool.name === name).inputSchema, args);
      const structuredContent = commerce.run(name, args, profile, token, context);
      return { status: 200, body: { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent } } };
    } catch (error) {
      return { status: 200, body: { jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: error.message }] } } };
    }
  }
  return { status: 200, body: { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } } };
}

module.exports = { tools, handleMcp };
