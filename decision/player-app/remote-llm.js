import { randomUUID } from "node:crypto";
import { OpenAILLM, decisionSchema, playDecisionSchema } from "../llm.js";
import { schemaStructureHash } from "../schema-structure.js";


const LOCAL_SCHEMAS = [decisionSchema, playDecisionSchema].map(schemaStructureHash);

export function gatewayURL(value) {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.hash || url.search || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)))
    throw new Error("Use the company's HTTPS service address. HTTP is allowed only on this computer for development.");
  return url.href.replace(/\/$/, "");
}



export class GatewayClient {
  constructor({ url, credentials = null, fetchImpl = fetch, protocol = 1 }) {
    this.url = gatewayURL(url);
    this.credentials = credentials;
    this.fetch = fetchImpl;
    this.suspended = null;
    this.onUnavailable = () => {};
    this.protocol = protocol;
  }
  get ready() { return Boolean(this.credentials?.token && Date.parse(this.credentials.expires_at) > Date.now()); }
  async enroll(code, deviceId) {
    const response = await this.fetch(`${this.url}/v1/enroll`, { method: "POST", redirect: "error",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: code.trim(), device_id: deviceId }),
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message || "Could not register this invitation.");
    if (![1, 2].includes(result.protocol) || !/^krb_[A-Za-z0-9_-]{43}$/.test(result.token || "") || !Number.isFinite(Date.parse(result.expires_at)))
      throw new Error("The companion service returned an invalid invitation response.");
    this.credentials = result;
    this.updateRequired = result.protocol !== this.protocol;
    this.suspended = null;
    return this.publicAccount();
  }
  publicAccount() {
    return this.credentials ? { tester_id: this.credentials.tester_id, expires_at: this.credentials.expires_at, connected: this.ready, decision_suspended: this.suspended,
      spending_policy: this.spendingPolicy, update_required: this.updateRequired === true, pause_reason: this.pauseReason } : { connected: false };
  }
  async account() {
    if (!this.ready) throw new Error("Register your invitation to start playing.");
    const response = await this.fetch(`${this.url}/v1/account`, { redirect: "error",
      headers: { Authorization: `Bearer ${this.credentials.token}` }, signal: AbortSignal.timeout(10000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message || "Could not connect to the companion.");
    if (result.protocol !== this.protocol || !Array.isArray(result.accepted_schema_hashes) || !LOCAL_SCHEMAS.every(hash => result.accepted_schema_hashes.includes(hash))) {
      this.updateRequired = true;
      throw new Error("Update required. Download the latest companion app to keep playing.");
    }
    this.updateRequired = false;
    if (!Array.isArray(result.models) || !result.models.length) throw new Error("No companion model is enabled for your invitation. Please contact the team.");
    this.spendingPolicy = result.spending_policy;
    if (this.protocol === 2) {
      if (!result.configuration?.prompt_version || !Array.isArray(result.configuration.characters) || !result.configuration.pipeline?.steps)
        throw new Error("The service did not provide the companion configuration.");
      this.configuration = result.configuration;
    }
    return result;
  }
  resume() { this.suspended = null; this.pauseReason = null; }
  async suspend(context, requestId) {
    this.suspended = "Connection lost. Your companion has left the world. Invite them again to reconnect.";
    await context.record({ kind: "gateway_suspended", request_id: requestId,
      reason: "unconfirmed_provider_receipt", policy: "no_automatic_new_request_after_uncertain_transport", resume: "explicit_invite" });
    this.onUnavailable(this.suspended);
  }
  llm(provider = "openai") {
    if (provider !== "openai") throw new Error("This beta currently supports OpenAI companion models.");
    if (this.protocol === 2) return { remote: true, decide: (input, context) => this.decideContext(input, context) };
    return { decide: async (input, context) => {
      if (this.suspended) throw new Error(this.suspended);
      if (!this.ready) throw new Error("Your companion invitation has expired. Please contact the team.");
      const endpoint = `${this.url}/v1/responses`;
      const client = new OpenAILLM(this.credentials.token, { endpoint,
        fetchImpl: async (url, options) => {
          if (url !== endpoint) throw new Error("The decision endpoint changed unexpectedly.");
          const id = randomUUID();
          await context.record({ kind: "gateway_request", request_id: id, service: new URL(this.url).host });
          let response, raw;
          try {
            response = await this.fetch(endpoint, { ...options, redirect: "error", headers: { ...options.headers, "X-Companion-Request-Id": id } });


            raw = await response.text();
          }
          catch (error) {



            if (!options.signal?.aborted) await this.suspend(context, id);
            throw error;
          }
          await context.record({ kind: "gateway_response", request_id: id, status: response.status, replayed: response.headers.get("x-companion-replayed") === "true" });
          if (!response.ok) {
            let failure; try { failure = JSON.parse(raw).error; } catch { /* handled below */ }
            if (["DAILY_ALLOWANCE", "GLOBAL_DAILY_ALLOWANCE", "TESTING_PAUSED"].includes(failure?.code)) {
              this.suspended = failure.message;
              this.pauseReason = failure.code;
              this.onUnavailable(this.suspended);
            }
          }
          if (response.status >= 500) {
            let error;
            try { error = JSON.parse(raw); } catch { error = null; }
            if (!error || error.error?.code === "REQUEST_UNCERTAIN") await this.suspend(context, id);
          }
          return new Response(raw || null, { status: response.status, statusText: response.statusText, headers: response.headers });
        },
      });
      return client.decide(input, context);
    } };
  }
  async decideContext(input, context) {
    if (this.suspended) throw new Error(this.suspended);
    if (!this.ready || !this.configuration) throw new Error("Invite your companion to load its service configuration.");
    const id = randomUUID(), prompt_version = this.configuration.prompt_version;
    const { catalog, ...play } = input.play || {};


    const conversation = context.conversation?.archive
      ? await context.conversation.archive.reference(input.conversation, this.configuration.conversation_session)
      : input.conversation;
    const body = { character_id: context.character.id, prompt_version, observation: input.observation,
      conversation, play, task_state: { state: input.task_state, memory: input.memory,
        ...(input.review_candidate ? { review: { candidate: input.review_candidate, changes: input.review_changes } } : {}) } };
    const encoded = JSON.stringify(body);
    const decision_ref = context.linkDecisionInput?.({ request_id: id, prompt_version, context: body, play: input.play });
    await context.record({ kind: "gateway_request", request_id: id, prompt_version, ...(decision_ref ? { decision_ref } : {}) });
    let response, result;
    try {
      response = await this.fetch(`${this.url}/v2/decisions`, { method: "POST", redirect: "error",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.credentials.token}`, "X-Companion-Request-Id": id },
        body: encoded, signal: context.signal ? AbortSignal.any([context.signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000) });
      result = await response.json();
    } catch (error) {
      context.finishDecisionInput?.({ request_id: id, confirmed: false });
      if (!context.signal?.aborted) await this.suspend(context, id);
      throw error;
    }
    context.finishDecisionInput?.({ request_id: id, confirmed: response.ok });
    await context.record({ kind: "gateway_response", request_id: id, prompt_version: result.prompt_version || prompt_version, status: response.status });
    if (!response.ok) {
      if (["DAILY_ALLOWANCE", "GLOBAL_DAILY_ALLOWANCE", "TESTING_PAUSED", "PROMPT_VERSION", "CONVERSATION_SNAPSHOT", "INPUT_BUDGET_EXCEEDED", "INPUT_BUDGET_MISMATCH"].includes(result.error?.code)) {
        this.pauseReason = result.error.code;
        this.suspended = result.error.code === "TESTING_PAUSED" ? "The companion is temporarily paused. Please try again later." : result.error.message;
        this.onUnavailable(this.suspended);
      } else if (result.error?.code === "REQUEST_UNCERTAIN") await this.suspend(context, id);
      throw new Error(result.error?.message || "The companion could not complete the decision.");
    }
    if (result.prompt_version !== prompt_version) { await this.suspend(context, id); throw new Error("The decision configuration changed unexpectedly."); }
    for (const event of result.events || []) await context.record(event);
    return result.decision;
  }
}
