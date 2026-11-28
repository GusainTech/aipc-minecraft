// The player app's copy of the engine uses this file in place of usage-accounting.js
// (player-app-build.json): the app decides through the Aro server, which keeps the accounts, so
// the PC holds no model names or prices. A response is described without a cost.
export const PRICE_SOURCE = null;
export const PRICE_CHECKED_AT = null;
export const STANDARD_USD_PER_MILLION = Object.freeze({});
export function usageAccounting({ provider, model, response, context_window = null, input_summary = null }) {
  return { provider, requested_model: model, response_model: response?.model || null,
    service_tier: response?.service_tier || null, receipt: response?.usage ? "provider_usage" : "unavailable",
    price_checked_at: null, price_source: null, context_window, input_summary, estimated_cost_usd: null,
    cost_unavailable_reason: "This build has no price table." };
}
