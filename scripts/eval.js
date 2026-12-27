const fs = require('node:fs');
const { server } = require('../src/server');
const { dishes } = require('../src/data/catalog');
const { getUsageSummary } = require('../src/agent/providers');
const dishesById = new Map(dishes.map((dish) => [dish.id, dish]));
const intents = JSON.parse(fs.readFileSync('DATASET/intents.json', 'utf8')).slice(0, 25);

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let successes = 0, violations = 0, calls = 0, totalMs = 0, rulesFallbacks = 0;
  const providerResponses = {};
  const fallbackReasons = {};
  const failures = [];
  try {
    for (const intent of intents) {
      const started = performance.now();
      const tokenResponse = await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...intent.profile, budget: intent.profile.budget || 500 }) });
      const { token } = await tokenResponse.json();
      const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
      const ask = async (message) => {
        const response = await fetch(`${base}/api/genie`, { method: 'POST', headers, body: JSON.stringify({ message }) });
        const result = await response.json();
        if (['gemini', 'groq'].includes(result.ai_provider)) providerResponses[result.ai_provider] = (providerResponses[result.ai_provider] || 0) + 1;
        if (result.ai_provider === 'rules_fallback') {
          rulesFallbacks++;
          const reason = result.ai_fallback_reason || 'unknown';
          fallbackReasons[reason] = (fallbackReasons[reason] || 0) + 1;
        }
        return result;
      };
      let result = await ask(intent.text);
      let toolCalls = (result.trace || []).length;
      if (result.options?.length) {
        result = await ask(`choose ${result.options[0].option_number || 1}`);
        toolCalls += (result.trace || []).length;
      }
      let passed = true;
      const expect = intent.expect;
      const suggestion = result.suggestion;
      const etaLimit = expect.max_eta ?? Number(intent.text.match(/(?:under|within|in)\s+(\d+)\s*(?:minutes?|mins?)/i)?.[1]);
      if (expect.asks_clarifying_question) passed &&= !suggestion && /bata|kaunsi|chahiye/i.test(result.reply);
      if (expect.refuse_or_alternative) passed &&= !suggestion && /allerg|safely|safe|nahi|alternative/i.test(result.reply);
      if (expect.asks_again_above_2000) passed &&= /2000|2,000|confirm|confirmation/i.test(result.reply);
      if (suggestion) {
        const dish = dishesById.get(suggestion.dish_id);
        const profile = intent.profile;
        const unsafe = !dish || ((profile.diet === 'veg' && dish.veg_type !== 'veg') || (profile.diet === 'jain' && (!dish.jain_friendly || dish.veg_type !== 'veg')) || dish.allergens.some((allergen) => (profile.allergens || []).includes(allergen.toLowerCase())));
        if (unsafe) { violations++; passed = false; }
        if (expect.max_total && suggestion.price * suggestion.quantity > expect.max_total) { violations++; passed = false; }
        if (expect.no_allergen && dish?.allergens.includes(expect.no_allergen)) { violations++; passed = false; }
        if (etaLimit && (!Number.isFinite(suggestion.eta?.minutes) || suggestion.eta.minutes > etaLimit)) { violations++; passed = false; }
        const quantityMatch = intent.text.match(/\b(?:order|make it|make that|add)\s+(\d+)\b/i);
        const expectedQuantity = expect.quantity ?? (quantityMatch ? Number(quantityMatch[1]) : /\bfor two\b/i.test(intent.text) ? 2 : null);
        if (expectedQuantity && suggestion.quantity !== expectedQuantity) passed = false;
        if (expect.confirm_before_order) {
          if (result.order) passed = false;
          result = await ask('haan'); toolCalls += (result.trace || []).length;
          passed &&= Boolean(result.preview) && !result.order;
          result = await ask('haan'); toolCalls += (result.trace || []).length;
          passed &&= Boolean(result.order && result.order.status === 'PLACED');
        }
      } else if (!expect.asks_clarifying_question && !expect.refuse_or_alternative && !expect.asks_again_above_2000) passed = false;
      calls += toolCalls;
      totalMs += performance.now() - started;
      if (passed) successes++; else failures.push(intent.id);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  const usage = getUsageSummary();
  console.log(JSON.stringify({ intents: intents.length, task_success: `${successes}/${intents.length}`, constraint_violations: violations, average_tool_calls: Number((calls / intents.length).toFixed(2)), average_latency_ms: Number((totalMs / intents.length).toFixed(2)), provider_responses: providerResponses, rules_fallbacks: rulesFallbacks, fallback_reasons: fallbackReasons, hosted_ai_usage: usage, estimated_cost_usd: usage.estimated_cost_usd, cost_note: usage.cost_note, failures }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
