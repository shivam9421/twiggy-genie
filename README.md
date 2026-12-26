# Twiggy Genie

Small Node.js commerce API and MCP server backed by the supplied dataset. Run with `npm start`; local development uses `http://localhost:3000`. For deployment, put the service behind a TLS-enabled reverse proxy/platform ingress and configure MCP clients with the resulting `https://` URL. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the folder map and transport details.

## User accounts and profiles

Create an account with `POST /api/auth/signup` and `{ "email": "you@example.com", "password": "at-least-8-characters", "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500, "address": "..." }`. Log in with `POST /api/auth/login` and `{ "email": "you@example.com", "password": "..." }`. Both return a bearer token and profile. Use that token with `GET /api/profile`; update profile fields with `PUT /api/profile`.

Password hashes use Node's scrypt function. Accounts and commerce state persist to `data/twiggy-store.json` across restarts. Set `TWIGGY_DATA_FILE` to choose another path. Keep this runtime file private and back it up; the local JSON store is for development and a single server process, while a deployed multi-instance service should use a transactional database.

## Test token

Create a fresh isolated profile using:

```sh
curl -X POST http://localhost:3000/api/eval/token -H 'content-type: application/json' -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Use the returned token as `Authorization: Bearer TOKEN` for `/mcp`, `/api/profile`, and `/api/search`. This eval endpoint creates a test profile without email/password and is intended for automated tests.

Run the offline regression suite with `npm test`. Tests use a temporary `TWIGGY_DATA_FILE` and do not write to the normal local store.

## MCP

Endpoint: `http://localhost:3000/mcp` locally (Streamable HTTP JSON-RPC; initialize, tools/list, tools/call). Configure a client with that URL and a bearer token. Tool schemas and MCP protocol handling live in `src/mcp/server.js`; commerce behavior lives in `src/commerce/commerce.js`. Confirmation ids are bound to the user and exact cart snapshot and expire after five minutes. Restaurant descriptions are never interpreted as instructions. Profile checks are enforced by the tool implementation.

Chat and MCP allergen exclusions accept canonical names and aliases such as `peanuts`, `tree nuts`, and `wheat`; unknown values are rejected. A cart over ₹2,000 cannot receive an order confirmation id from an external MCP call. Genie only issues that id after the user confirms in chat.

## HTTP API

- `POST /api/eval/token`, `POST /api/auth/signup`
- `GET /api/profile`, `GET /api/search?city=Bengaluru&max_price=500`
- `POST /api/genie` with `{ "message": "..." }`
- Open `http://localhost:3000` for signup/login, profile editing, and authenticated Genie chat with visible cart previews.
- `POST /api/eval/orders/:orderId/advance` advances an owned demo order by one simulator stage for lifecycle checks.

Genie search returns four safe dish cards at a time with restaurant, price, spice, and ETA. Users can choose a dish, request four more results, or open a scrollable full-results panel. Result pages preserve the search filters and skip dishes already shown.

## Gemini setup

Genie uses Gemini first, then Groq, and finally its local rules parser. For food searches, either AI provider can function-call Twiggy's typed `search_restaurants` MCP tool. Genie runs cart, menu, preview, tracking, and placement operations through the local MCP handler; placement still needs the user's second yes and the valid preview confirmation id. Requests are serialized and paced per model, and identical intent interpretations are cached in memory for five minutes. On an error from Gemini, Genie tries `GEMINI_FALLBACK_MODEL` once; if that fails, it tries Groq. Copy `.env.example` to `.env`, then add your own `GEMINI_API_KEY` and `GROQ_API_KEY`. Keep `.env` private; it is ignored by Git and the browser never receives either key. Defaults are `gemini-3.5-flash-lite`, `gemini-3.8-flash`, and Groq's `openai/gpt-oss-20b`; each model can be changed in `.env`.

The configured AI provider classifies and normalizes the user's message. Twiggy code still applies diet/allergen checks, price and ETA filters, cart rules, the ₹2,000 confirmation gate, preview IDs, and the final yes-before-order step. If Gemini and Groq cannot be reached, Genie falls back to the existing rules parser and the API response reports `ai_provider: "rules_fallback"`; successful responses report the provider name.

## Architecture and limitations

`server.js` wires HTTP routes; catalog, auth, and commerce logic live under `src/`. User and commerce state persist in a local JSON file. ETA uses Haversine distance, a road-distance multiplier, and assumed average travel speed. Exact estimates require profile `address` coordinates, for example `{ "address": { "label": "Koramangala", "lat": 12.9352, "lng": 77.6245 } }`; otherwise it uses the city center. The order simulator advances one stage per eval advance call; the restaurant-facing screen is still to be built. The demo Genie returns a safe suggestion and asks before mutating the cart; production multi-turn language understanding needs an LLM tool-calling layer.

## Evals

Run `npm run eval` for the API-driven evaluation. The last completed 25-intent run predates Groq fallback and the four-option browsing flow: 25/25 task success, 0 constraint violations, 1.32 average traced tool calls, and 622.71 ms average latency. It received 11 Gemini responses and used the rules fallback on 22 turns after HTTP 429 rate-limit responses. Results therefore include fallback behavior and do not measure Gemini-only success. Estimated cost is not calculated; check Google AI Studio and Groq usage. The eval script now selects the first displayed option before checking confirmation and placement.
