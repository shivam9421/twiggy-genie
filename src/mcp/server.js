const tools = [
  { name: 'search_restaurants', description: 'Search open restaurants and profile-safe dishes by city, restaurant, cuisine, dish name, category, allergen exclusions, price, rating, spice, or delivery ETA, with optional pagination.', inputSchema: { type: 'object', properties: { city: { type: 'string' }, cuisine: { type: 'string' }, restaurant_name: { type: 'string' }, dish_name: { type: 'string' }, category: { type: 'string' }, exclude_allergens: { type: 'array', items: { type: 'string' } }, max_price: { type: 'number' }, min_rating: { type: 'number' }, max_eta: { type: 'number' }, min_spice: { type: 'number' }, max_spice: { type: 'number' }, veg: { type: 'boolean' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 30 } }, additionalProperties: false } },
  { name: 'get_menu', description: 'Get a restaurant menu with a per-dish profile eligibility flag.', inputSchema: { type: 'object', properties: { restaurant_id: { type: 'string' } }, required: ['restaurant_id'], additionalProperties: false } },
  { name: 'add_to_cart', description: 'Add a profile-safe dish to the authenticated user cart.', inputSchema: { type: 'object', properties: { dish_id: { type: 'string' }, quantity: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['dish_id'], additionalProperties: false } },
  { name: 'view_cart', description: 'View the authenticated user cart and total.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'remove_from_cart', description: 'Remove a dish from the authenticated user cart.', inputSchema: { type: 'object', properties: { dish_id: { type: 'string' } }, required: ['dish_id'], additionalProperties: false } },
  { name: 'clear_cart', description: 'Remove all items from the authenticated user cart.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'preview_order', description: 'Preview cart and issue an expiring confirmation id. Orders above ₹2,000 require user confirmation in Genie before an order confirmation id can be issued.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'place_order', description: 'Place the exact cart snapshot after the in-app Genie has confirmed with the user. External MCP requests are rejected unless they carry trusted in-app confirmation context.', inputSchema: { type: 'object', properties: { confirmation_id: { type: 'string' } }, required: ['confirmation_id'], additionalProperties: false } },
  { name: 'track_order', description: 'Track one of the authenticated user orders.', inputSchema: { type: 'object', properties: { order_id: { type: 'string' } }, additionalProperties: false } },
  { name: 'cancel_order', description: 'Cancel an owned order while it is still cancellable.', inputSchema: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'], additionalProperties: false } },
];
for (const tool of tools) tool.outputSchema = { type: 'object', additionalProperties: true };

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
      const structuredContent = commerce.run(name, message.params.arguments || {}, profile, token, context);
      return { status: 200, body: { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent } } };
    } catch (error) {
      return { status: 200, body: { jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: error.message }] } } };
    }
  }
  return { status: 200, body: { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } } };
}

module.exports = { tools, handleMcp };
