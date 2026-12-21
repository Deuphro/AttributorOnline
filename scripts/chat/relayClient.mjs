/* scripts/chat/relayClient.mjs — le client navigateur qui parle À NOTRE RELAIS.

   Même interface que modelClient (une méthode chat()), donc agentRuntime.mjs
   ne voit aucune différence entre un endpoint direct et notre relais serveur :
   changer d'endpoint ne change AUCUNE logique.

   La clé et l'endpoint sont envoyés à notre serveur (/api/llm/relay) qui les
   relaie vers le fournisseur — jamais stockés, jamais journalisés (relay.js).
   C'est le mode « chacun sa clé, n'importe quel endpoint ». */

export function createRelayClient({
  relayUrl = "/api/llm/relay",
  baseUrl = "",
  apiKey = "",
  model = "",
  timeoutMs = 120000,
  fetchImpl = globalThis.fetch
} = {}) {
  async function chat({ messages = [], tools = null, toolChoice = "auto", jsonMode = false, timeoutMs: callTimeoutMs = null } = {}) {
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new Error("chat() attend un tableau `messages` non vide.");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), callTimeoutMs ?? timeoutMs);
    let res;
    try {
      res = await fetchImpl(relayUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          baseUrl,
          apiKey,
          model,
          messages,
          tools: Array.isArray(tools) && tools.length ? tools : undefined,
          toolChoice,
          jsonMode
        })
      });
    } finally {
      clearTimeout(timer);
    }

    let data = null;
    try {
      data = await res.json();
    } catch {
      /* réponse non-JSON : on remonte au moins le statut */
    }

    if (!res.ok || data?.error) {
      const error = new Error(data?.error?.message || `Relais HTTP ${res.status}`);
      error.status = res.status ?? null;
      error.retryable = Boolean(data?.error?.retryable);
      error.cors = Boolean(data?.error?.cors);
      error.code = data?.error?.code ?? null;
      throw error;
    }

    return {
      content: data?.content ?? "",
      toolCalls: data?.toolCalls ?? null,
      finishReason: data?.finishReason ?? null
    };
  }

  return { chat };
}
