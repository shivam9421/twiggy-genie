const crypto = require('node:crypto');
const { restaurants, dishes } = require('../data/catalog');
const { loadState, saveState } = require('../data/persistence');
const { normalizeAllergens, supportedAllergens } = require('../auth/auth');
const { categoryFor } = require('../data/category-rules');
const imageManifest = require('../data/dish-images.json');

function createCommerce() {
  const state = loadState();
  const carts = new Map(state.carts);
  const orders = new Map(state.orders);
  const confirmations = new Map(state.confirmations);
  const favorites = new Map(state.favorites || []);
  const userIdsByToken = new Map((state.users || []).map(([token, profile]) => [token, profile.user_id || token]));
  let migratedStableOwnership = false;
  const stableCarts = new Map();
  for (const [oldOwner, items] of carts.entries()) {
    const owner = userIdsByToken.get(oldOwner) || oldOwner;
    stableCarts.set(owner, [...(stableCarts.get(owner) || []), ...(Array.isArray(items) ? items : [])]);
    if (owner !== oldOwner) migratedStableOwnership = true;
  }
  carts.clear();
  for (const [owner, items] of stableCarts.entries()) carts.set(owner, items);
  for (const [orderId, order] of orders.entries()) {
    if (!order.user_id) {
      order.user_id = userIdsByToken.get(order.token) || `legacy:${order.token}`;
      delete order.token;
      orders.set(orderId, order);
      migratedStableOwnership = true;
    }
  }
  const stableFavorites = new Map();
  for (const [oldOwner, items] of favorites.entries()) {
    const owner = userIdsByToken.get(oldOwner) || oldOwner;
    stableFavorites.set(owner, [...(stableFavorites.get(owner) || []), ...(Array.isArray(items) ? items : [items])]);
    if (owner !== oldOwner) migratedStableOwnership = true;
  }
  favorites.clear();
  for (const [owner, items] of stableFavorites.entries()) favorites.set(owner, items);
  function persist() {
    saveState({ ...loadState(), carts: [...carts.entries()], orders: [...orders.entries()], confirmations: [...confirmations.entries()], favorites: [...favorites.entries()] });
  }
  if (migratedStableOwnership) persist();

  const userIdFor = (profile, token) => profile?.user_id || token;
  const restaurantView = (restaurant) => {
    if (!restaurant) return null;
    const { description, ...safe } = restaurant;
    return safe;
  };

  function dishView(dish, restaurant) {
    const image = imageManifest.images[dish.id] || null;
    return { ...dish, display_category: categoryFor(dish, restaurant), image: image ? { ...image } : { url: null, alt: `${dish.name} photo unavailable`, type: 'placeholder', attribution: null } };
  }

  function isEligible(dish, profile) {
    if (!profile) return false;
    let blockedAllergens;
    try { blockedAllergens = normalizeAllergens(profile.allergens); } catch { return false; }
    if (dish.allergens?.some((allergen) => blockedAllergens.includes(allergen.toLowerCase()))) return false;
    if (profile.diet === 'veg' && dish.veg_type !== 'veg') return false;
    if (profile.diet === 'jain' && (!dish.jain_friendly || dish.veg_type !== 'veg')) return false;
    if (profile.diet === 'eggetarian' && dish.veg_type === 'nonveg') return false;
    return true;
  }
  function passesRequestAllergens(dish, excluded = []) {
    const blocked = normalizeAllergens(excluded);
    return !dish.allergens?.some((allergen) => blocked.includes(allergen.toLowerCase()));
  }

  const cityCenters = {
    Bengaluru: { lat: 12.9716, lng: 77.5946 }, Mumbai: { lat: 19.076, lng: 72.8777 },
    Delhi: { lat: 28.6139, lng: 77.209 }, Hyderabad: { lat: 17.385, lng: 78.4867 },
    Chennai: { lat: 13.0827, lng: 80.2707 }, Pune: { lat: 18.5204, lng: 73.8567 },
  };
  function deliveryEta(restaurant, dish, profile) {
    const address = profile.address;
    const exact = address && typeof address === 'object' && Number.isFinite(Number(address.lat)) && Number.isFinite(Number(address.lng));
    const target = exact ? { lat: Number(address.lat), lng: Number(address.lng) } : cityCenters[profile.city] || cityCenters.Bengaluru;
    const rad = (degrees) => degrees * Math.PI / 180;
    const dLat = rad(target.lat - restaurant.lat), dLng = rad(target.lng - restaurant.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(restaurant.lat)) * Math.cos(rad(target.lat)) * Math.sin(dLng / 2) ** 2;
    const distanceKm = 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    const travelMinutes = Math.ceil(distanceKm * 1.25 / 22 * 60) + 5;
    return { minutes: dish.prep_minutes + travelMinutes, distance_km: Math.round(distanceKm * 10) / 10, travel_minutes: travelMinutes, estimate: exact ? 'address_coordinates' : 'city_center' };
  }

  function publicOrder(order) {
    const { token, user_id, ...safeOrder } = order;
    return safeOrder;
  }

  function isRestaurantOpenNow(restaurant, now = new Date()) {
    if (!restaurant?.is_open) return false;
    const match = String(restaurant.open_hours || '').match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
    if (!match) return false;
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
    const clock = Number(parts.find((part) => part.type === 'hour').value) * 60 + Number(parts.find((part) => part.type === 'minute').value);
    const open = Number(match[1]) * 60 + Number(match[2]);
    const close = Number(match[3]) * 60 + Number(match[4]);
    return open <= close ? clock >= open && clock < close : clock >= open || clock < close;
  }

  function run(name, args = {}, profile, token, context = {}) {
    const cartOwnerId = userIdFor(profile, token);
    const cart = carts.get(cartOwnerId) || [];
    carts.set(cartOwnerId, cart);
    switch (name) {
      case 'search_restaurants':
        const excludedAllergens = args.exclude_allergens == null ? [] : normalizeAllergens(args.exclude_allergens);
        const unverifiedProfileAllergens = (profile?.allergens || []).filter((allergen) => !supportedAllergens.has(allergen));
        const searchProfile = args.browse_unverified_allergens && unverifiedProfileAllergens.length
          ? { ...profile, allergens: (profile.allergens || []).filter((allergen) => supportedAllergens.has(allergen)) }
          : profile;
        const offset = Math.max(0, Number(args.offset) || 0);
        const limit = Math.max(1, Math.min(30, Number(args.limit) || 30));
        const results = restaurants.filter((r) => (!args.city || r.city.toLowerCase() === String(args.city).toLowerCase()) && (!args.cuisine || r.cuisine.toLowerCase().includes(String(args.cuisine).toLowerCase())) && (!args.restaurant_name || r.name.toLowerCase().includes(String(args.restaurant_name).toLowerCase())) && isRestaurantOpenNow(r))
          .filter((restaurant) => !args.min_rating || restaurant.rating >= Number(args.min_rating))
          .flatMap((restaurant) => dishes.filter((dish) => dish.restaurant_id === restaurant.id && isEligible(dish, searchProfile) && (!args.search_text || dish.name.toLowerCase().includes(String(args.search_text).toLowerCase()) || restaurant.name.toLowerCase().includes(String(args.search_text).toLowerCase()) || restaurant.cuisine.toLowerCase().includes(String(args.search_text).toLowerCase())) && (!args.dish_name || dish.name.toLowerCase().includes(String(args.dish_name).toLowerCase())) && (!args.category || categoryFor(dish, restaurant).toLowerCase() === String(args.category).toLowerCase()) && !dish.allergens?.some((allergen) => excludedAllergens.includes(allergen.toLowerCase())) && (!args.max_price || dish.price <= Number(args.max_price)) && (!args.max_eta || deliveryEta(restaurant, dish, profile).minutes <= Number(args.max_eta)) && (!args.max_spice || dish.spice_level <= Number(args.max_spice)) && (!args.min_spice || dish.spice_level >= Number(args.min_spice)) && (!args.veg || dish.veg_type === 'veg')).map((dish) => ({ restaurant: restaurantView(restaurant), dish: { ...dishView(dish, restaurant), eligible: unverifiedProfileAllergens.length ? false : isEligible(dish, profile), unverified_allergens: unverifiedProfileAllergens }, eta: deliveryEta(restaurant, dish, profile) })));
        results.sort((a, b) => a.eta.minutes - b.eta.minutes || (b.restaurant.rating || 0) - (a.restaurant.rating || 0) || (b.dish.rating || 0) - (a.dish.rating || 0));
        return results.slice(offset, offset + limit);
      case 'get_menu': {
        const restaurant = restaurants.find((item) => item.id === args.restaurant_id);
        if (!restaurant) throw new Error('Restaurant not found');
        return { restaurant: restaurantView(restaurant), dishes: dishes.filter((dish) => dish.restaurant_id === args.restaurant_id).map((dish) => ({ ...dish, eligible: isEligible(dish, profile) })) };
      }
      case 'add_to_cart': {
        const dish = dishes.find((item) => item.id === args.dish_id);
        const restaurant = dish && restaurants.find((item) => item.id === dish.restaurant_id);
        const requestAllergens = normalizeAllergens(args.exclude_allergens || []);
        if (!dish || !restaurant || !isRestaurantOpenNow(restaurant) || !isEligible(dish, profile) || !passesRequestAllergens(dish, requestAllergens)) throw new Error('Dish unavailable, restaurant closed, or dish violates profile/allergy restrictions');
        if (cart.some((item) => item.restaurant_id !== restaurant.id)) throw new Error('Cart can contain items from one restaurant only. Clear the cart first.');
        cart.push({ dish_id: dish.id, quantity: Math.max(1, Math.min(20, Number(args.quantity) || 1)), price: dish.price, restaurant_id: restaurant.id, exclude_allergens: requestAllergens });
        persist();
        return cart;
      }
      case 'replace_cart': {
        const oldIndex = cart.findIndex((item) => item.dish_id === args.old_dish_id);
        if (oldIndex < 0) throw new Error('Dish to replace was not found in the cart');
        const dish = dishes.find((item) => item.id === args.dish_id);
        const restaurant = dish && restaurants.find((item) => item.id === dish.restaurant_id);
        const previousItem = cart[oldIndex];
        const requestAllergens = normalizeAllergens([...new Set([...(previousItem.exclude_allergens || []), ...(args.exclude_allergens || [])])]);
        if (!dish || !restaurant || !isRestaurantOpenNow(restaurant) || !isEligible(dish, profile) || !passesRequestAllergens(dish, requestAllergens)) throw new Error('Dish unavailable, restaurant closed, or dish violates profile/allergy restrictions');
        const otherRestaurants = new Set(cart.filter((_, index) => index !== oldIndex).map((item) => item.restaurant_id));
        if (otherRestaurants.size && !otherRestaurants.has(restaurant.id)) throw new Error('Replacement must match the restaurant of the remaining cart items');
        cart.splice(oldIndex, 1, { dish_id: dish.id, quantity: Math.max(1, Math.min(20, Number(args.quantity) || previousItem.quantity || 1)), price: dish.price, restaurant_id: restaurant.id, exclude_allergens: requestAllergens });
        persist();
        return cart;
      }
      case 'view_cart':
        return { items: cart.map((item) => ({ ...item, dish: dishes.find((dish) => dish.id === item.dish_id) })), total: cart.reduce((sum, item) => sum + item.price * item.quantity, 0) };
      case 'list_orders':
        return [...orders.values()].filter((order) => order.user_id === userIdFor(profile, token)).sort((a, b) => b.created - a.created).map(publicOrder);
      case 'favorites':
        return (favorites.get(userIdFor(profile, token)) || []).map((item) => ({ ...item, dish: dishes.find((dish) => dish.id === item.item_id), restaurant: restaurants.find((restaurant) => restaurant.id === item.item_id) }));
      case 'favorite_add': {
        const itemType = args.item_type === 'restaurant' ? 'restaurant' : 'dish';
        const exists = itemType === 'dish' ? dishes.some((dish) => dish.id === args.item_id) : restaurants.some((restaurant) => restaurant.id === args.item_id);
        if (!exists) throw new Error('Favourite item not found');
        const userId = userIdFor(profile, token);
        const current = favorites.get(userId) || [];
        if (!current.some((item) => item.item_id === args.item_id && item.item_type === itemType)) current.push({ item_id: args.item_id, item_type: itemType, created_at: Date.now() });
        favorites.set(userId, current); persist(); return current;
      }
      case 'favorite_remove': {
        const userId = userIdFor(profile, token);
        const current = (favorites.get(userId) || []).filter((item) => item.item_id !== args.item_id);
        favorites.set(userId, current); persist(); return current;
      }
      case 'reorder': {
        const order = orders.get(args.order_id);
        if (!order || order.user_id !== userIdFor(profile, token)) throw new Error('Order not found');
        if (cart.length) throw new Error('Clear your cart before reordering an old order');
        for (const item of order.items) {
          const dish = dishes.find((entry) => entry.id === item.dish_id);
          const restaurant = dish && restaurants.find((entry) => entry.id === dish.restaurant_id);
          if (!dish || !restaurant || !isRestaurantOpenNow(restaurant) || !isEligible(dish, profile)) throw new Error('An old item is unavailable or no longer matches your profile');
          cart.push({ dish_id: dish.id, quantity: item.quantity, price: dish.price, restaurant_id: restaurant.id, exclude_allergens: normalizeAllergens(item.exclude_allergens || []) });
        }
        if (new Set(cart.map((item) => item.restaurant_id)).size > 1) { cart.splice(0); throw new Error('This old order had multiple restaurants and cannot be rebuilt in one cart'); }
        persist(); return { items: cart.map((item) => ({ ...item, dish: dishView(dishes.find((dish) => dish.id === item.dish_id), restaurants.find((restaurant) => restaurant.id === item.restaurant_id)) })), total: cart.reduce((sum, item) => sum + item.price * item.quantity, 0), needs_review: true };
      }
      case 'remove_from_cart': {
        const index = cart.findIndex((item) => item.dish_id === args.dish_id);
        if (index < 0) throw new Error('Dish not found in cart');
        cart.splice(index, 1);
        persist();
        return { items: cart.map((item) => ({ ...item, dish: dishes.find((dish) => dish.id === item.dish_id) })), total: cart.reduce((sum, item) => sum + item.price * item.quantity, 0) };
      }
      case 'update_cart_item': {
        const item = cart.find((entry) => entry.dish_id === args.dish_id);
        if (!item) throw new Error('Dish not found in cart');
        const quantity = Number(args.quantity);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) throw new Error('Quantity must be between 1 and 20');
        const dish = dishes.find((entry) => entry.id === item.dish_id);
        const restaurant = restaurants.find((entry) => entry.id === item.restaurant_id);
        if (!dish || !restaurant || !isRestaurantOpenNow(restaurant) || !isEligible(dish, profile) || !passesRequestAllergens(dish, item.exclude_allergens || [])) throw new Error('Cart item is no longer available or safe');
        item.quantity = quantity; item.price = dish.price; persist();
        return { items: cart.map((entry) => ({ ...entry, dish: dishes.find((dishItem) => dishItem.id === entry.dish_id) })), total: cart.reduce((sum, entry) => sum + entry.price * entry.quantity, 0) };
      }
      case 'clear_cart':
        cart.splice(0);
        persist();
        return { items: [], total: 0 };
      case 'preview_order': {
        if (!cart.length) throw new Error('Cart is empty');
        const total = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
        if (total > 2000 && context.userConfirmedLargeOrder !== true) {
          const approvalId = crypto.randomUUID();
          confirmations.set(approvalId, { kind: 'large_order_approval', token, expires: Date.now() + 300000, cart: JSON.stringify(cart) });
          persist();
          return { requires_large_order_confirmation: true, approval_id: approvalId, expires_in_seconds: 300, total, items: cart };
        }
        const confirmationId = crypto.randomUUID();
        confirmations.set(confirmationId, { kind: 'order_confirmation', token, expires: Date.now() + 300000, cart: JSON.stringify(cart) });
        persist();
        return { confirmation_id: confirmationId, expires_in_seconds: 300, total, items: cart };
      }
      case 'place_order': {
        if (args.approval_id) {
          const approval = confirmations.get(args.approval_id);
          if (!approval || approval.kind !== 'large_order_approval' || approval.token !== token || approval.expires < Date.now() || approval.cart !== JSON.stringify(cart)) throw new Error('Invalid, expired, or stale large-order approval');
          validateCartForCheckout(cart, profile);
          const confirmationId = crypto.randomUUID();
          confirmations.set(confirmationId, { kind: 'order_confirmation', token, expires: Date.now() + 300000, cart: JSON.stringify(cart) });
          confirmations.delete(args.approval_id);
          persist();
          return { requires_final_confirmation: true, confirmation_id: confirmationId, expires_in_seconds: 300, total: cart.reduce((sum, item) => sum + item.price * item.quantity, 0), items: cart };
        }
        const confirmation = confirmations.get(args.confirmation_id);
        if (!confirmation || confirmation.kind !== 'order_confirmation' || confirmation.token !== token || confirmation.expires < Date.now() || confirmation.cart !== JSON.stringify(cart)) throw new Error('Invalid, expired, or stale confirmation');
        validateCartForCheckout(cart, profile);
        const id = `O${crypto.randomUUID().slice(0, 8)}`;
        const items = cart.splice(0);
        const etaMinutes = Math.max(...items.map((item) => {
          const dish = dishes.find((entry) => entry.id === item.dish_id);
          const restaurant = restaurants.find((entry) => entry.id === item.restaurant_id);
          return deliveryEta(restaurant, dish, profile).minutes;
        }));
        const order = { id, user_id: userIdFor(profile, token), status: 'PLACED', items, eta_minutes: etaMinutes, created: Date.now() };
        orders.set(id, order);
        confirmations.delete(args.confirmation_id);
        persist();
        return publicOrder(order);
      }
      case 'track_order': {
        const userId = userIdFor(profile, token);
        const order = args.order_id ? orders.get(args.order_id) : [...orders.values()].filter((item) => item.user_id === userId).sort((a, b) => b.created - a.created)[0];
        if (!order || order.user_id !== userId) throw new Error('Order not found');
        if (!Number.isFinite(order.eta_minutes)) {
          order.eta_minutes = Math.max(...order.items.map((item) => {
            const dish = dishes.find((entry) => entry.id === item.dish_id);
            const restaurant = restaurants.find((entry) => entry.id === item.restaurant_id);
            return deliveryEta(restaurant, dish, profile).minutes;
          }));
          persist();
        }
        return publicOrder(order);
      }
      case 'cancel_order': {
        const order = orders.get(args.order_id);
        if (!order || order.user_id !== userIdFor(profile, token) || !['PLACED', 'ACCEPTED'].includes(order.status)) throw new Error('Order cannot be cancelled');
        order.status = 'CANCELLED';
        persist();
        return publicOrder(order);
      }
      default: throw new Error(`Unknown commerce operation: ${name}`);
    }
  }

  function validateCartForCheckout(items, profile) {
    if (!items.length) throw new Error('Cart is empty');
    for (const item of items) {
      const dish = dishes.find((entry) => entry.id === item.dish_id);
      const restaurant = dish && restaurants.find((entry) => entry.id === dish.restaurant_id);
      if (!dish || !restaurant || item.restaurant_id !== restaurant.id) throw new Error('A cart dish is no longer available');
      if (!restaurant.is_open || !isRestaurantOpenNow(restaurant)) throw new Error(`${restaurant.name} is closed and cannot accept this order`);
      if (!isEligible(dish, profile) || !passesRequestAllergens(dish, item.exclude_allergens || [])) throw new Error(`${dish.name} no longer passes your diet or allergen checks`);
      if (Number(item.price) !== Number(dish.price)) throw new Error(`${dish.name} price changed. Review the cart and preview again`);
    }
  }

  function advanceOrder(orderId, userId) {
    const order = orders.get(orderId);
    if (!order || order.user_id !== userId) throw new Error('Order not found');
    const next = { PLACED: 'ACCEPTED', ACCEPTED: 'PREPARING', PREPARING: 'OUT_FOR_DELIVERY', OUT_FOR_DELIVERY: 'DELIVERED' };
    if (!next[order.status]) throw new Error('Order cannot advance from its current status');
    order.status = next[order.status];
    persist();
    return publicOrder(order);
  }
  return { run, advanceOrder };
}

module.exports = { createCommerce };
