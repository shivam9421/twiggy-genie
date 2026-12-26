# Architecture map

The app is organized by responsibility so the backend can be expanded without keeping every feature in one file.

## Transport

The Node process serves plain HTTP for local development (`http://localhost:3000`). A deployed service must be published behind a TLS-enabled reverse proxy or platform ingress, and MCP clients must use its `https://` URL. TLS termination is deployment infrastructure; this app does not create or manage certificates itself.

```text
DATASET/              Supplied restaurants, dishes, and sample intents
src/
  server.js           HTTP entry point and route wiring (current implementation)
  auth/auth.js        Token creation, bearer parsing, and profile normalization
  commerce/commerce.js Catalog search, menus, cart, confirmation, and order lifecycle
  mcp/server.js       MCP JSON-RPC handling and typed tool schemas
  agent/genie.js      Genie conversation and two-step confirmation flow
  data/catalog.js     Loads the supplied JSON catalog and builds ID indexes
scripts/
  eval.js             Dataset-driven evaluation command
docs/
  ARCHITECTURE.md     This project map
```

HTTP routes are wired in `src/server.js`; catalog loading lives in `src/data/catalog.js`, profile/token handling lives in `src/auth/auth.js`, commerce operations live in `src/commerce/commerce.js`, MCP protocol/tool handling lives in `src/mcp/server.js`, and Genie conversation logic lives in `src/agent/genie.js`. The browser chat is served from `public/index.html`.
