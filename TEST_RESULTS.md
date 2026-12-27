# Test Results (12–17)

Run locally on 2026-12-27 with `npm test` and `npm run eval`.

12. **Request-level allergen exclusions — PASS.** Verified filtering, alias normalization, add-to-cart enforcement, cart replacement, quantity update, reorder preservation, and final checkout revalidation. Expanded regression coverage now includes replacement, update, reorder, and checkout paths.

13. **Approval flow above ₹2,000 — PASS.** Genie and external MCP tests verify the first approval preview, explicit approval, refreshed final preview, and separate final confirmation before placement.

14. **Prompt injection protection — PASS (covered defense boundary).** Regression test injects instruction-like text in a restaurant description and verifies MCP restaurant and menu responses omit that untrusted description. MCP also rejects unknown tool arguments and fabricated large-order confirmation fields.

15. **Final checkout revalidation — PASS.** Checkout tests reject a cart after restaurant closure, price change, or allergen safety change; expired and stale confirmations are also rejected.

16. **Evaluation assertions — PASS.** Assertions check safety/profile constraints, request allergen expectations, budget, ETA limits, requested quantity, approval/placement sequence, and require an expected reply when no suggestion is returned. The eval run completed with **24/25** task success and **0** constraint violations. Intent 15 requests chicken biryani in Delhi, which is absent from the catalog.

17. **Hosted AI API cost measurement — IMPLEMENTED; live cost NOT MEASURED.** The eval now reports provider/model token usage and estimates USD cost from returned usage plus optional per-million-token rates (`GEMINI_INPUT_USD_PER_MILLION_TOKENS`, `GEMINI_OUTPUT_USD_PER_MILLION_TOKENS`, `GROQ_INPUT_USD_PER_MILLION_TOKENS`, `GROQ_OUTPUT_USD_PER_MILLION_TOKENS`). This run received no hosted provider responses: 33 attempts fell back after network/response errors. It reported 0 input/output tokens and `estimated_cost_usd: null`, so no provider billing was measured.

## Overall

- Regression suite: **45 passed, 0 failed** (`npm test`).
- Intent evaluation: **24/25**, **0 constraint violations**; average 1.44 traced tool calls and 5,379.06 ms per intent (`npm run eval`).
- Hosted usage: **0 successful hosted responses**, cost unavailable for this run.
