const conversations = new Map();
const { dishesById, restaurants } = require('../data/catalog');
const { createInterpreter } = require('./providers');
const { handleMcp } = require('../mcp/server');
const { updateProfile, supportedAllergens } = require('../auth/auth');

function createGenie(commerce) {
  const allergenGroups = [
    { name: 'peanut', words: ['peanut', 'groundnut'] },
    { name: 'tree_nut', words: ['tree nut', 'tree_nut', 'almond', 'cashew', 'walnut'] },
    { name: 'gluten', words: ['gluten', 'wheat'] },
    { name: 'dairy', words: ['dairy', 'milk', 'lactose'] },
    { name: 'shellfish', words: ['shellfish', 'prawn', 'shrimp'] },
    { name: 'soy', words: ['soy', 'soya'] },
    { name: 'egg', words: ['egg'] },
  ];
  const allergenNamesIn = (value) => {
    const normalized = String(value).toLowerCase().replace(/[_-]/g, ' ').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ');
    const found = allergenGroups.filter((group) => group.words.some((word) => new RegExp(`\\b${word.replace('_', '[ _-]?')}s?\\b`, 'i').test(normalized))).map((group) => group.name);
    if (/\bnuts?\b/.test(normalized)) found.push('peanut', 'tree_nut');
    return [...new Set(found)];
  };
  const classifyAllergenIntent = (value) => {
    const normalized = String(value).toLowerCase().replace(/[_-]/g, ' ').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ');
    const names = allergenNamesIn(normalized);
    const question = /[?؟]/.test(String(value)) || /\b(?:does .+ have|does .+ contain|is there|hai kya|kya .+ hai)\b/.test(normalized);
    const negatedAllergy = /\b(?:not allergic|isn't allergic|is not allergic|no allergy|don't have an allergy|dont have an allergy|nahi allergic)\b/.test(normalized);
    const avoid = /\b(?:free|without|avoid|exclude|no|bina|nahi chahiye|can't eat|cannot eat|cant eat|allergic|allergy)\b/.test(normalized) && !negatedAllergy;
    const selfAllergy = !negatedAllergy && /\b(?:i am|i'm|i have|i cant eat|i can't eat|i cannot eat|mujhe|meri allergy)\b/.test(normalized) && /\b(?:allergic|allergy|cant eat|can't eat|cannot eat)\b/.test(normalized);
    return { names: avoid ? names : [], question, selfAllergy };
  };
  const isYes = (value) => /^(?:yes|yeah|yep|haan|ha|हाँ|जी)(?:\s+(?:please|kar do|kardo|add karo|add kar do|kijiye|ji|जी))[?.! ]*$/i.test(value.trim()) || /^(?:yes|yeah|yep|haan|ha|हाँ|जी)[?.! ]*$/i.test(value.trim());
  const isNo = (value) => /^(?:no|nope|nah|cancel|nahi|नहीं)(?:\s+(?:thanks|thank you|please|chahiye|kar do|karo|kijiye|ji|जी))[?.! ]*$/i.test(value.trim()) || /^(?:no|nope|nah|cancel|nahi|नहीं)[?.! ]*$/i.test(value.trim());
  const ai = createInterpreter();
  const interpret = ai?.interpret;
  function callMcp(name, args, profile, token, context = {}) {
    const response = handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args || {} } }, commerce, profile, token, context);
    const result = response.body?.result;
    if (!result || result.isError) throw new Error(result?.content?.[0]?.text || response.body?.error?.message || 'MCP tool call failed');
    return result.structuredContent;
  }
  function searchViaGemini(message, profile, token, persistentExclusions = []) {
    return ai.search(message, (name, modelArgs) => {
      const normalized = String(message).toLowerCase().replace(/[.,;:!?]/g, ' ').replace(/\s+/g, ' ');
      const priceText = normalized.replace(/(?:under|below|within|less than|se\s*kam)\s*\d+\s*(?:minutes?|mins?)\b/gi, ' ');
      const priceMatch = priceText.match(/(?:under|below|within|₹|rs\.?\s*)\s*₹?\s*(\d+)|\b(\d+)\s*(?:ke\s*)?(?:under|se\s*kam|tak\s*ka)\b/);
      const etaMatch = normalized.match(/\b(?:under|below|within|less than|se\s*kam)\s*(\d+)\s*(?:minutes?|mins?)\b|\b(\d+)\s*(?:minutes?|mins?|minute)\s*(?:se\s*kam|ke\s*andar)\b/);
      const explicitPrice = priceMatch ? Number(priceMatch[1] || priceMatch[2]) : undefined;
      const explicitEta = etaMatch ? Number(etaMatch[1] || etaMatch[2]) : undefined;
      const args = { ...modelArgs, city: profile.city };
      args.offset = 0;
      args.limit = 30;
      const explicitCuisine = [...new Set(restaurants.map((restaurant) => restaurant.cuisine))]
        .find((cuisine) => normalized.includes(cuisine.toLowerCase()));
      if (explicitCuisine) args.cuisine = explicitCuisine;
      else delete args.cuisine;
      args.max_price = explicitPrice ?? (Number.isFinite(Number(modelArgs.max_price)) ? Number(modelArgs.max_price) : profile.budget);
      if (explicitPrice !== undefined) args.max_price = Math.min(args.max_price, explicitPrice);
      if (explicitEta !== undefined) args.max_eta = Math.min(Number(modelArgs.max_eta) || explicitEta, explicitEta);
      if (/spicy|hot|teekha/.test(normalized) && !/mild|less spicy/.test(normalized)) args.min_spice = Math.max(3, Number(args.min_spice) || 0);
      if (/mild|less spicy/.test(normalized)) args.max_spice = Math.min(2, Number(args.max_spice) || 2);
      if (/vegetarian|\bveg\b/.test(normalized) && !/non.?veg/.test(normalized)) args.veg = true;
      const requestedExclusions = classifyAllergenIntent(message).names;
      const excluded = [...new Set([...(profile.allergens || []), ...persistentExclusions, ...requestedExclusions])].filter((allergen) => supportedAllergens.has(allergen));
      if (excluded.length) args.exclude_allergens = excluded;
      else delete args.exclude_allergens;
      args.browse_unverified_allergens = (profile.allergens || []).some((allergen) => !supportedAllergens.has(allergen));
      return callMcp(name, args, profile, token);
    });
  }
  function loadNextSearchPage(state, profile, token) {
    const offset = (state.searchOffset || 0) + 30;
    const page = callMcp('search_restaurants', { ...state.lastSearchArgs, offset, limit: 30 }, profile, token);
    const seen = new Set((state.searchResults || []).map((item) => item.dish.id));
    state.searchResults = [...(state.searchResults || []), ...page.filter((item) => !seen.has(item.dish.id))];
    state.searchOffset = offset;
    state.canContinue = page.length === 30;
  }
  function browseResponse(state, options, fullList = false) {
    const numbered = options.map((item, index) => ({ ...item, option_number: fullList ? index + 1 : state.visibleCount - options.length + index + 1 }));
    const warning = state.browseOnly
      ? `Catalog mein ${state.unverifiedAllergens.join(', ')} ki jaankari nahi hai. Yeh sirf browse karne ke results hain; inhe safe nahi maana ja sakta aur cart mein add nahi kar sakte. `
      : '';
    return {
      reply: fullList
        ? `${warning}Yeh aapke filters ke andar ${state.searchResults.length} matching options ki poori list hai.${state.browseOnly ? '' : ' Kisi option ka number choose karein.'}`
        : `${warning}Yeh agle ${options.length} options hain.${state.browseOnly ? '' : ' Inme se number choose karein, ya 4 aur dekh lein.'}`,
      options: numbered,
      browse: { has_more: state.visibleCount < state.searchResults.length || state.canContinue, full_list: fullList, browse_only: Boolean(state.browseOnly) },
      trace: [],
    };
  }
  function replyWithRules(message, profile, token, toolSearchResults) {
    const text = String(message || '').trim();
    const normalized = text.toLowerCase().replace(/[.,;:!?]/g, ' ').replace(/\s+/g, ' ').trim();
    const hasQuestionMark = /[?؟]/.test(text);
    let state = conversations.get(token) || { stage: 'idle' };

    const mentionedGroup = allergenGroups.find((group) => group.words.some((word) => normalized.includes(word)) || (group.name === 'tree_nut' && /\bnuts?\b/.test(normalized)));
    const allergenIntent = classifyAllergenIntent(text);
    const asksAllergen = mentionedGroup && (allergenIntent.question || /(?:is this|is it|is there|yeh|isme|is me|hai kya|does (?:this|it|that|the dish) (?:have|contain)|does .+ contain)/.test(normalized) || hasQuestionMark) && !/\b(?:lunch|dinner|breakfast|food|meal)\b/.test(normalized);
    if (asksAllergen) {
      if (!state.dishId) return { reply: 'Kis dish ke baare mein pooch rahe hain? Dish ka naam bata dein.', trace: [] };
      const catalogDish = dishesById.get(state.dishId);
      const menu = catalogDish && callMcp('get_menu', { restaurant_id: catalogDish.restaurant_id }, profile, token);
      const dish = menu?.dishes.find((item) => item.id === state.dishId);
      if (!dish) return { reply: 'Is dish ki allergen details nahi mil paayi. Restaurant se confirm karna behtar hoga.', trace: ['get_menu'] };
      const listed = (dish.allergens || []).map((item) => item.toLowerCase()).includes(mentionedGroup.name);
      const answer = listed
        ? `${dish.name} ke dataset allergen record mein ${mentionedGroup.name} listed hai, isliye yeh us allergen-free nahi hai.`
        : `${dish.name} ke dataset allergen record mein ${mentionedGroup.name} listed nahi hai. Cross-contact ki jaankari dataset mein nahi hai.`;
      return { reply: `${answer} Kya ise cart mein add karun?`, trace: ['get_menu'] };
    }

    const mentionedAllergens = allergenIntent.names;
    if (allergenIntent.selfAllergy && mentionedAllergens.length) {
      try {
        const updated = updateProfile(token, { allergens: [...(profile.allergens || []), ...mentionedAllergens] });
        profile.allergens = updated.allergens;
      } catch {
        // Keep the session search safe even when this helper is called without a persisted account.
      }
    }
    const unverifiedAllergens = (profile.allergens || []).filter((allergen) => !supportedAllergens.has(allergen));
    const safetyExclusions = [...new Set([...(state.safetyExclusions || []), ...mentionedAllergens])];

    if (/^(?:clear|empty|khaali|खाली)\s+(?:the\s+)?cart[?.! ]*$/i.test(normalized)) {
      const cart = callMcp('clear_cart', {}, profile, token);
      conversations.set(token, { stage: 'idle' });
      return { reply: 'Cart khaali kar diya.', cart, trace: ['clear_cart'] };
    }

    const asksOrderTracking = /^(?:time batao|eta batao|order ka (?:time|eta|status) batao|(?:mera|my) order (?:status|track) batao|track (?:my )?order|where is my order|order kahan hai|kab tak aayega)[?.! ]*$/.test(normalized);
    if (asksOrderTracking) {
      try {
        const order = callMcp('track_order', state.lastOrderId ? { order_id: state.lastOrderId } : {}, profile, token);
        const etaMinutes = Number.isFinite(state.lastEtaMinutes) ? state.lastEtaMinutes : order.eta_minutes;
        const etaText = Number.isFinite(etaMinutes) ? `Estimated delivery time order place karte waqt ${etaMinutes} minutes tha.` : 'Mere paas is order ka ETA available nahi hai.';
        const statusText = order.status === 'DELIVERED' ? 'Order deliver ho chuka hai.' : `Order status ${order.status} hai.`;
        conversations.set(token, { ...state, stage: 'idle', lastOrderId: order.id });
        return { reply: `${statusText} ${etaText}`, order, trace: ['track_order'] };
      } catch (error) {
        conversations.set(token, { stage: 'idle' });
        return { reply: `Order track nahi kar paya: ${error.message}`, trace: ['track_order'] };
      }
    }

    if (state.stage === 'browse' && /^(?:(?:show|dikhao|dikhana)\s+)?(?:poori|puri|full|all|saari|sab)\b.*(?:list|options?|results?)|^(?:show|dikhao)\s+all\b|^(?:list|options?|results?)\s+(?:poori|puri|all)$/i.test(normalized)) {
      let pages = 0;
      while (state.canContinue && pages < 100) { loadNextSearchPage(state, profile, token); pages++; }
      state.visibleCount = state.searchResults.length;
      conversations.set(token, state);
      return browseResponse(state, state.searchResults, true);
    }

    if (state.stage === 'browse' && /^(?:aur(?:\s+4)?|4\s+aur|more|show\s+more|show\s+4\s+more|next(?:\s+4)?|aur\s+dikhao)\b/i.test(normalized)) {
      const start = state.visibleCount || 0;
      const target = start + 4;
      while (target > state.searchResults.length && state.canContinue) loadNextSearchPage(state, profile, token);
      const options = state.searchResults.slice(start, target);
      state.visibleCount = start + options.length;
      conversations.set(token, state);
      if (!options.length) return { reply: 'Is search mein aur matching options nahi hain. Nayi preference ke saath search kar sakte hain.', trace: [] };
      return browseResponse(state, options);
    }

    if (state.stage === 'browse') {
      if (isYes(normalized)) {
        return { reply: state.browseOnly
          ? `Catalog mein ${state.unverifiedAllergens.join(', ')} ki jaankari nahi hai. Results sirf browse ke liye hain; inhe safe nahi maana ja sakta aur cart mein add nahi kar sakte.`
          : 'Pehle dikhaye gaye options mein se number choose karein, ya 4 aur options dekhein.', trace: [] };
      }
      const selection = normalized.match(/^(?:(?:choose|select|option|number)\s*)?(\d{1,2}|d\d+)$/i);
      const visible = state.searchResults.slice(0, state.visibleCount || 4);
      let chosen = null;
      if (selection) {
        const value = selection[1];
        chosen = /^d/i.test(value)
          ? visible.find((item) => item.dish.id.toLowerCase() === value.toLowerCase())
          : visible[Number(value) - 1];
      } else {
        const requestedName = normalized.replace(/^(?:choose|select)\s+/, '').trim();
        const named = visible.filter((item) => item.dish.name.toLowerCase() === requestedName || item.dish.name.toLowerCase().includes(requestedName));
        if (named.length === 1 && requestedName.length > 2) chosen = named[0];
      }
      if (chosen) {
        if (state.browseOnly) {
          return { reply: `Catalog mein ${state.unverifiedAllergens.join(', ')} ki jaankari nahi hai. Main is dish ko safe verify nahi kar sakta, isliye cart mein add nahi karunga.`, trace: [] };
        }
        const requestedQuantity = Number(state.requestedQuantity) || 1;
        conversations.set(token, { ...state, stage: 'add', dishId: chosen.dish.id, quantity: requestedQuantity, lastEtaMinutes: chosen.eta.minutes, selectedRestaurant: chosen.restaurant.name });
        return {
          reply: `${chosen.dish.name} at ${chosen.restaurant.name}: ₹${chosen.dish.price}, spice ${chosen.dish.spice_level}/5, ETA ${chosen.eta.minutes} min. Ise cart mein add karun?`,
          suggestion: { dish_id: chosen.dish.id, quantity: requestedQuantity, restaurant: chosen.restaurant.name, price: chosen.dish.price, eta: chosen.eta },
          trace: [],
        };
      }
      if (/^(?:choose|select)\b/.test(normalized)) return { reply: 'Dikhaye gaye options mein se number ya dish ka naam choose karein.', trace: [] };
    }

    if (state.stage === 'add' && /^(?:make it|make that|quantity|do)\s+(?:two|2|three|3|four|4|\d+)\b/.test(normalized)) {
      const quantityMatch = normalized.match(/\b(two|three|four|\d+)\b/);
      const quantity = ({ two: 2, three: 3, four: 4 })[quantityMatch?.[1]] || Number(quantityMatch?.[1]) || 1;
      conversations.set(token, { ...state, quantity });
      return { reply: `Quantity ${quantity} set. Add this dish to your cart?`, suggestion: { dish_id: state.dishId, quantity }, trace: [] };
    }
    if (/^(?:swap|replace)\b/.test(normalized)) {
      const currentCart = callMcp('view_cart', {}, profile, token);
      const matchingName = currentCart.items.find((item) => normalized.includes(String(item.dish?.name || '').toLowerCase()));
      const oldItem = matchingName || (currentCart.items.length === 1 ? currentCart.items[0] : null);
      if (!oldItem && currentCart.items.length > 1) return { reply: 'Cart mein kaunsi dish replace karni hai? Uska naam bata dein.', trace: ['view_cart'] };
      state = oldItem
        ? { ...state, replaceCart: true, replaceDishId: oldItem.dish_id }
        : { ...state, replaceCart: false, replaceDishId: undefined };
    }
    if (state.stage === 'idle' && /^(?:make it two|make it 2|swap (?:the )?.+|replace .+)/.test(normalized)) {
      return { reply: 'Pehle kaunsi dish ya cart item change karni hai? Dish ka naam bata dein.', trace: [] };
    }

    if (isNo(normalized)) {
      if (state.stage === 'large_request_confirm') {
        conversations.set(token, { stage: 'idle', safetyExclusions });
        return { reply: 'Theek hai, bada order nahi banaya. Aap koi chhota order dhoondh sakte hain.', trace: [] };
      }
      if (state.stage === 'large_confirm') {
        callMcp('clear_cart', {}, profile, token);
        conversations.set(token, { stage: 'idle', safetyExclusions });
        return { reply: 'Theek hai, bada order cancel karke cart khaali kar diya.', trace: ['clear_cart'] };
      }
      conversations.set(token, { stage: 'idle', safetyExclusions });
      return { reply: 'Theek hai, maine order place nahi kiya. Aap kuch aur dhoondhna chahenge?', trace: [] };
    }
    if (unverifiedAllergens.length && ['add', 'place', 'large_confirm', 'large_request_confirm'].includes(state.stage) && isYes(normalized)) {
      conversations.set(token, { ...state, stage: 'idle' });
      return { reply: `Catalog mein ${unverifiedAllergens.join(', ')} ki jaankari nahi hai. Main dish ko safe verify nahi kar sakta, isliye cart/order aage nahi badhaunga.`, trace: [] };
    }
    if (isYes(normalized) && state.stage === 'idle') {
      return { reply: 'Kis cheez ke liye haan? Pehle dish ya cuisine bataiye, phir main cart preview dikhaunga.', trace: [] };
    }
    if (isYes(normalized) && state.stage === 'add') {
      try {
        const cartTool = state.replaceCart ? 'replace_cart' : 'add_to_cart';
        if (cartTool === 'replace_cart') commerce.run(cartTool, { old_dish_id: state.replaceDishId, dish_id: state.dishId, quantity: state.quantity || 1, exclude_allergens: state.safetyExclusions || [] }, profile, token);
        else callMcp(cartTool, { dish_id: state.dishId, quantity: state.quantity || 1, exclude_allergens: state.safetyExclusions || [] }, profile, token);
        const preview = callMcp('preview_order', {}, profile, token);
        if (preview.requires_large_order_confirmation) {
          conversations.set(token, { ...state, stage: 'large_confirm' });
          const cart = callMcp('view_cart', {}, profile, token);
          return { reply: `Cart total ₹${preview.total} hai, jo ₹2,000 se zyada hai. Kya aap is bade order ke saath aage badhna chahte hain?`, preview: { ...preview, items: cart.items, eta_minutes: state.lastEtaMinutes }, trace: ['add_to_cart', 'view_cart', 'preview_order'] };
        }
        conversations.set(token, { ...state, stage: 'place', confirmationId: preview.confirmation_id });
        const cart = callMcp('view_cart', {}, profile, token);
        return { reply: 'Yeh aapka cart preview hai. Details check karke batayein: order place karun?', preview: { ...preview, items: cart.items, eta_minutes: state.lastEtaMinutes }, trace: ['add_to_cart', 'view_cart', 'preview_order'] };
      } catch (error) {
        conversations.set(token, { stage: 'idle' });
        return { reply: `I couldn't prepare that cart: ${error.message}. Please try another request.`, trace: ['add_to_cart'] };
      }
    }
    if (isYes(normalized) && state.stage === 'large_confirm') {
      try {
        const preview = callMcp('preview_order', {}, profile, token, { userConfirmedLargeOrder: true });
        const cart = callMcp('view_cart', {}, profile, token);
        conversations.set(token, { ...state, stage: 'place', confirmationId: preview.confirmation_id });
        return { reply: 'Theek hai. Yeh final cart preview hai. Order place karun?', preview: { ...preview, items: cart.items, eta_minutes: state.lastEtaMinutes }, trace: ['preview_order', 'view_cart'] };
      } catch (error) {
        conversations.set(token, { stage: 'idle' });
        return { reply: `Final preview nahi bana: ${error.message}`, trace: ['preview_order'] };
      }
    }
    if (isYes(normalized) && state.stage === 'large_request_confirm') {
      try {
        const exclusions = [...new Set([...(profile.allergens || []).filter((allergen) => supportedAllergens.has(allergen)), ...(state.safetyExclusions || [])])];
        const results = callMcp('search_restaurants', { city: profile.city, max_price: profile.budget, dish_name: state.pendingDishName, exclude_allergens: exclusions, limit: 30 }, profile, token);
        const chosen = results[0];
        if (!chosen) {
          conversations.set(token, { stage: 'idle', safetyExclusions });
          return { reply: 'Profile, allergy aur city checks ke baad is dish ka option nahi mila. Cart nahi badla.', trace: ['search_restaurants'] };
        }
        callMcp('add_to_cart', { dish_id: chosen.dish.id, quantity: state.pendingQuantity, exclude_allergens: state.safetyExclusions || [] }, profile, token);
        const preview = callMcp('preview_order', {}, profile, token, { userConfirmedLargeOrder: true });
        const cart = callMcp('view_cart', {}, profile, token);
        conversations.set(token, { stage: 'place', confirmationId: preview.confirmation_id, lastEtaMinutes: chosen.eta.minutes, selectedRestaurant: chosen.restaurant.name });
        return { reply: 'Request approve ho gaya. Final cart preview dekhein; order place karne ke liye alag se confirm karein.', preview: { ...preview, items: cart.items, eta_minutes: chosen.eta.minutes }, trace: ['search_restaurants', 'add_to_cart', 'preview_order', 'view_cart'] };
      } catch (error) {
        conversations.set(token, { stage: 'idle', safetyExclusions });
        return { reply: `Bada order ready nahi hua: ${error.message}`, trace: ['search_restaurants', 'add_to_cart', 'preview_order'] };
      }
    }
    if (isYes(normalized) && state.stage === 'place') {
      try {
        const order = callMcp('place_order', { confirmation_id: state.confirmationId }, profile, token, { userConfirmedOrder: true });
        conversations.set(token, { stage: 'idle', lastOrderId: order.id, lastEtaMinutes: state.lastEtaMinutes });
        return { reply: `Order placed. Order ID ${order.id}; status: ${order.status}.`, order, trace: ['place_order'] };
      } catch (error) {
        conversations.set(token, { stage: 'idle' });
        return { reply: `I couldn't place the order: ${error.message}. Please review your cart and try again.`, trace: ['place_order'] };
      }
    }

    if (state.stage !== 'idle') state = { ...state, stage: 'idle' };
    if (normalized.length < 8 || /^(something(?: nice)?|anything|surprise me|food|hungry)$/.test(normalized)) {
      return { reply: 'Kis type ka khana chahiye? Cuisine ya dish, budget, aur koi preference bata dein.', trace: [] };
    }
    const args = { ...(state.lastSearchArgs || {}), city: profile.city, max_price: profile.budget };
    const knownProfileAllergens = (profile.allergens || []).filter((allergen) => supportedAllergens.has(allergen));
    const knownSafetyExclusions = [...new Set([...knownProfileAllergens, ...safetyExclusions])].filter((allergen) => supportedAllergens.has(allergen));
    if (knownSafetyExclusions.length) args.exclude_allergens = knownSafetyExclusions;
    args.browse_unverified_allergens = unverifiedAllergens.length > 0;
    const priceText = normalized.replace(/(?:under|below|within|less than|se\s*kam)\s*\d+\s*(?:minutes?|mins?)\b/gi, ' ');
    const budget = priceText.match(/(?:under|below|within|₹|rs\.?\s*)\s*₹?\s*(\d+)|\b(\d+)\s*(?:ke\s*)?(?:under|se\s*kam|tak\s*ka)\b/);
    if (budget) args.max_price = Number(budget[1] || budget[2]);
    const etaLimit = normalized.match(/\b(?:under|below|within|less than|se\s*kam)\s*(\d+)\s*(?:minutes?|mins?)\b|\b(\d+)\s*(?:minutes?|mins?|minute)\s*(?:se\s*kam|ke\s*andar)\b/);
    if (etaLimit) args.max_eta = Number(etaLimit[1] || etaLimit[2]);
    if (/mild|less spicy/.test(normalized)) args.max_spice = 2;
    if (/spicy|hot|teekha/.test(normalized) && !/mild|less spicy/.test(normalized)) args.min_spice = 3;
    const quantityMatch = normalized.match(/\b(\d+)\s+(?:(?:paneer|chicken|veg)\s+)?(?:orders?|plates?|items?|biryanis?|dosa|dosas|people|persons?)\b/);
    const requestedQuantity = quantityMatch ? Number(quantityMatch[1]) : /\bfor two\b/.test(normalized) ? 2 : 1;
    if (requestedQuantity >= 10 && /paneer biryani|paneer/.test(normalized)) {
      const pendingDishName = /paneer biryani/.test(normalized) ? 'paneer biryani' : 'paneer';
      conversations.set(token, { ...state, stage: 'large_request_confirm', pendingDishName, pendingQuantity: requestedQuantity, safetyExclusions });
      return { reply: `Is request mein ${requestedQuantity} items hain; total ₹2,000 se zyada ho sakta hai. Kya main availability check karke final cart preview banaun?`, requires_budget_confirmation: true, trace: [] };
    }
    if (/south indian/.test(normalized)) args.cuisine = 'South Indian';
    else if (/chinese/.test(normalized)) args.cuisine = 'Chinese';
    else if (/north indian/.test(normalized)) args.cuisine = 'North Indian';
    else if (/italian/.test(normalized)) args.cuisine = 'Italian';
    if (/vegetarian|\bveg\b/.test(normalized) && !/non.?veg/.test(normalized)) args.veg = true;
    const requestedExclusions = classifyAllergenIntent(text).names;
    if (requestedExclusions.length) args.exclude_allergens = requestedExclusions;
    args.offset = 0;
    args.limit = 30;
    const requestedTerms = ['prawn', 'chicken biryani', 'egg fried rice', 'paneer biryani', 'paneer', 'dosa', 'dessert', 'chinese', 'jain'];
    const namedTerm = /^(?:swap|replace)\b/.test(normalized) ? null : requestedTerms.find((term) => normalized.includes(term));
    if (namedTerm && !['chinese', 'jain', 'dessert'].includes(namedTerm)) args.dish_name = namedTerm;
    const requestedMatches = toolSearchResults || callMcp('search_restaurants', args, profile, token);
    const namedMatches = namedTerm && !['chinese', 'jain', 'dessert'].includes(namedTerm)
      ? requestedMatches.filter(({ dish }) => dish.name.toLowerCase().includes(namedTerm)) : requestedMatches;
    const spiceMatches = [...namedMatches].sort((a, b) => a.eta.minutes - b.eta.minutes || (b.dish.rating || 0) - (a.dish.rating || 0));
    if (namedTerm && !spiceMatches.length && /prawn|egg fried rice/.test(namedTerm)) {
      return { reply: `Aapki allergy/profile ke kaaran ${namedTerm} safely recommend nahi kar sakta. Koi alternative cuisine chahiye?`, trace: ['search_restaurants'] };
    }
    matches = spiceMatches;
    if (!matches.length) {
      conversations.set(token, { stage: 'idle', safetyExclusions });
      return { reply: 'Aapke profile aur filters ke andar safe option nahi mila. Budget ya cuisine badal kar try karein.', trace: ['search_restaurants'] };
    }
    const firstOptions = matches.slice(0, 4);
    const browseState = {
      ...state,
      stage: 'browse',
      searchResults: matches,
      searchOffset: 0,
      canContinue: matches.length === 30,
      visibleCount: firstOptions.length,
      lastSearchArgs: args,
      requestedQuantity,
      safetyExclusions,
      browseOnly: unverifiedAllergens.length > 0,
      unverifiedAllergens,
    };
    conversations.set(token, browseState);
    return {
      reply: browseState.browseOnly
        ? `Catalog mein ${unverifiedAllergens.join(', ')} allergy verify nahi hoti. Neeche ke options sirf browse ke liye hain; inhe safe nahi maana ja sakta aur cart mein add nahi kar sakte.`
        : matches.length <= 4
          ? `Yeh aapke filters ke andar sabhi ${matches.length} safe options hain. Inme se number choose karein.`
          : 'Yeh pehle 4 safe options hain. Inme se number choose karein, ya 4 aur dekh lein.',
      options: firstOptions.map((item, index) => ({ ...item, option_number: index + 1 })),
      browse: { has_more: matches.length > firstOptions.length || browseState.canContinue, full_list: matches.length <= 4, browse_only: browseState.browseOnly },
      trace: ['search_restaurants'],
    };
  }
  async function reply(message, profile, token) {
    if (!interpret) return replyWithRules(message, profile, token);
    const state = conversations.get(token) || { stage: 'idle' };
    const browseCommand = state.stage === 'browse' && /^(?:aur|4\s+aur|more|show\s+more|show\s+4\s+more|next|poori|puri|full|all|saari|sab|choose|select|option|number|show\s+(?:full|all|poori|puri))\b|^\d{1,2}$/i.test(String(message).trim());
    if (browseCommand) return { ...replyWithRules(message, profile, token), ai_provider: 'local_browse' };
    try {
      const intent = await interpret(message, {
        profile: { diet: profile.diet, allergens: profile.allergens, city: profile.city, budget: profile.budget },
        stage: state.stage,
        dishId: state.dishId,
      });
      let normalized = message;
      if (intent.intent === 'YES') normalized = 'haan';
      else if (intent.intent === 'NO') normalized = 'nahi';
      else if (intent.intent === 'QUANTITY') normalized = `make it ${intent.quantity}`;
      else if (intent.intent === 'SEARCH' && intent.query) normalized = intent.query;
      else if (intent.intent === 'TRACKING') normalized = 'time batao';
      // Search constraints are enforced from the user's original words by the local
      // parser and commerce layer. Don't let a model-generated tool call add or
      // narrow filters (for example, an invented ETA) and turn valid matches empty.
      if (intent.intent === 'SEARCH') {
        return { ...replyWithRules(message, profile, token), ai_provider: 'local_search' };
      }
      return { ...replyWithRules(normalized, profile, token), ai_provider: intent.provider || 'gemini' };
    } catch (error) {
      // If Gemini is temporarily unavailable, preserve ordering while still applying code-level checks.
      const reason = Number.isFinite(Number(error.status)) ? `http_${error.status}` : 'network_or_response_error';
      return { ...replyWithRules(message, profile, token), ai_provider: 'rules_fallback', ai_fallback_reason: reason };
    }
  }
  function replyLocal(message, profile, token) {
    return replyWithRules(message, profile, token);
  }
  return { reply, replyLocal };
}

module.exports = { createGenie };
