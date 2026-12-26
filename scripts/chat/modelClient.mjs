/* scripts/chat/modelClient.mjs — l'appelant LLM unique, OpenAI-compatible.

   Un seul client pour /v1/chat/completions, partagé par les DEUX extrémités :
   - le serveur Node (chat/bot.js, via un import dynamique) pour les rooms
     « ai » publique et privées ;
   - le navigateur (scripts/chat/agentRuntime.mjs) pour le mode BYOK où la clé
     de l'utilisateur ne quitte jamais sa machine.

   Pour rester importable dans les deux mondes, ce module est du ESM PURE : pas
   de `node:` built-in, seulement fetch/AbortController/setTimeout — globaux
   dans Node et dans le navigateur.

   Le protocole est le dénominateur commun des endpoints : POST
   {base}/v1/chat/completions avec {model, messages, stream:false, ...}. Ollama
   expose lui aussi ce chemin, donc le réglage local par défaut continue de
   marcher sans branche parallèle. */

export class ModelClientError extends Error {
  constructor(message, { status = null, cors = false, retryable = false, code = null } = {}) {
    super(message);
    this.name = "ModelClientError";
    this.status = status;
    this.cors = cors;
    this.retryable = retryable;
    this.code = code;
  }
}

/* Normalise ce que l'utilisateur colle comme URL. On accepte l'hôte nu
   (https://api.openai.com), l'hôte suffixé /v1, l'endpoint complet, et même
   l'URL Ollama native /api/chat (dont on déduit /v1/chat/completions). */
export function buildEndpoint(baseUrl) {
  const raw = String(baseUrl ?? "").trim();
  if (!raw) {
    throw new ModelClientError("An endpoint URL is required to call a model.", { code: "no-base-url" });
  }
  const withoutQuery = raw.split("?")[0];
  if (/(\/chat\/completions)$/.test(withoutQuery)) return withoutQuery;
  const nativeChat = withoutQuery.match(/^(.*)\/api\/chat$/);
  if (nativeChat) return `${nativeChat[1]}/v1/chat/completions`;
  const cleaned = withoutQuery.replace(/\/+$/, "");
  if (cleaned.endsWith("/v1")) return `${cleaned}/chat/completions`;
  return `${cleaned}/v1/chat/completions`;
}

/* Un texte de réponse peut arriver soit en string, soit en liste de parties
   (certains providers servent {content:[{type:"text",text:...}]}). On
   normalise les deux formes. */
function normalizeContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" ? part.text ?? part.content ?? "" : String(part ?? "")))
      .join("");
  }
  return "";
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

function isAbortError(error) {
  return (
    error?.name === "AbortError" ||
    error?.code === 20 ||
    (error instanceof globalThis.DOMException && error.name === "AbortError")
  );
}

export function createModelClient({
  baseUrl,
  apiKey = "",
  model = "",
  timeoutMs = 120000,
  attempts = 4,
  retryDelaysMs = [3000, 6000, 12000, 24000],
  maxTokens = 600,
  temperature = 0.2,
  topP = 0.9,
  fetchImpl = globalThis.fetch,
  redirect = "error",
  onRetry = null
} = {}) {
  const endpoint = buildEndpoint(baseUrl);

  function headers() {
    const out = { "Content-Type": "application/json" };
    if (apiKey && String(apiKey).trim()) {
      out.Authorization = `Bearer ${String(apiKey).trim()}`;
    }
    return out;
  }

  function retryDelay(attempt) {
    return retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)] ?? 30000;
  }

  function notifyRetry({ attempt, willRetry, error }) {
    if (typeof onRetry === "function") {
      try {
        onRetry({ attempt, willRetry, delayMs: willRetry ? retryDelay(attempt) : 0, error });
      } catch {
        /* un observateur qui casse ne doit pas faire tomber l'appel */
      }
    }
  }

  /* L'appel unitaire, habillé de sa gestion de timeout. Le corps est construit
     par l'appelant pour qu'un changement de mode JSON en cours de route
     (fallback ci-dessous) parte d'un corps propre. */
  async function callOnce(body, callTimeout) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), callTimeout);
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: headers(),
        signal: controller.signal,
        /* "error" par défaut : les endpoints /v1 ne redirigent pas. Au relais,
           interdire la redirection empêche un hôte autorisé de renvoyer le
           fetch vers une IP interne (SSRF par redirection). */
        redirect,
        body: JSON.stringify(body)
      });
      let text = "";
      try {
        text = await response.text();
      } catch {
        /* corps illisible: ce n'est pas le message qui compte, c'est le statut */
      }
      if (!response.ok) {
        throw new ModelClientError(`HTTP ${response.status}: ${text || response.statusText}`, {
          status: response.status,
          retryable: RETRYABLE_STATUS.has(response.status)
        });
      }
      if (!text) return { content: "", toolCalls: null, finishReason: null };
      const data = JSON.parse(text);
      const choice = data?.choices?.[0];
      const message = choice?.message ?? {};
      const toolCalls = Array.isArray(message.tool_calls)
        ? message.tool_calls.map((tc) => ({
            id: tc?.id ?? null,
            name: tc?.function?.name ?? null,
            arguments: typeof tc?.function?.arguments === "string" ? tc.function.arguments : JSON.stringify(tc?.function?.arguments ?? {})
          }))
        : null;
      return {
        content: normalizeContent(message.content),
        toolCalls,
        finishReason: choice?.finish_reason ?? null
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function chat({ messages = [], tools = null, toolChoice = "auto", jsonMode = false, timeoutMs: callTimeoutMs = null } = {}) {
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new ModelClientError("chat() expects a non-empty `messages` array.", { code: "no-messages" });
    }
    /* Certains providers rejettent response_format (erreur 4xx). On retombe
       alors sur la promesse de JSON du system prompt, comme le faisait Ollama
       sans format contraint. C'est le mode dégradé de la spec. */
    let jsonEnabled = Boolean(jsonMode);
    const effectiveTimeout = callTimeoutMs ?? timeoutMs;

    for (let attempt = 0; attempt < attempts; attempt++) {
      const body = {
        model,
        messages,
        stream: false,
        temperature,
        top_p: topP,
        max_tokens: maxTokens
      };
      if (Array.isArray(tools) && tools.length) {
        body.tools = tools;
        body.tool_choice = toolChoice;
      }
      if (jsonEnabled && !body.tools) {
        body["response_format"] = { type: "json_object" };
      }
      try {
        const out = await callOnce(body, effectiveTimeout);
        /* Un 200 peut arriver avec un content VIDE (passerelle en cold start,
           refus silencieux, finish_reason inhabituel). Ce n'est pas une réponse
           exploitable : soit on reproduit demander sans le mode JSON (certains
           endpoints l'acceptent silencieusement sans produire de texte), soit
           on retente, soit on lève une erreur lisible. */
        const hasText = String(out.content ?? "").trim().length > 0;
        const hasTools = Array.isArray(out.toolCalls) && out.toolCalls.length > 0;
        if (hasText || hasTools) {
          return out;
        }
        if (jsonEnabled && !body.tools) {
          /* Peut-être que response_format est ignoré en silence : on retire le
             JSON contraint et on rejoue, sans consommer de tentative. */
          jsonEnabled = false;
          attempt--;
          continue;
        }
        throw new ModelClientError(
          `The endpoint returned an empty content (200). The model returned nothing (finish_reason: ${out.finishReason ?? "n/a"}). Try again or try another model.`,
          { code: "empty-response", retryable: true }
        );
      } catch (error) {
        if (error instanceof ModelClientError) {
          if (jsonEnabled && error.status && error.status < 500 && /response_format|json_object/i.test(error.message)) {
            jsonEnabled = false;
            attempt--; /* ne consomme pas une tentative */
            continue;
          }
          if (error.retryable && attempt < attempts - 1) {
            notifyRetry({ attempt, willRetry: true, error });
            await new Promise((resolve) => setTimeout(resolve, retryDelay(attempt)));
            continue;
          }
          throw error;
        }
        if (isAbortError(error)) {
          const wrapped = new ModelClientError(`Timed out after ${Math.round(effectiveTimeout / 1000)}s on ${endpoint}`, {
            code: "timeout",
            retryable: true
          });
          if (attempt < attempts - 1) {
            notifyRetry({ attempt, willRetry: true, error: wrapped });
            await new Promise((resolve) => setTimeout(resolve, retryDelay(attempt)));
            continue;
          }
          throw wrapped;
        }
        /* EAI_AGAIN est une erreur DNS temporaire : une nouvelle tentative peut
           réussir. Les autres échecs réseau (dont CORS dans le navigateur) ne
           sont pas retentés automatiquement. */
        const causeCode = error?.cause?.code ?? error?.code ?? null;
        const wrapped = new ModelClientError(
          `Could not reach ${endpoint} (${error?.message ?? error}${causeCode ? `; ${causeCode}` : ""}). If you are in the browser, check that the endpoint allows CORS requests or use the server relay.`,
          { cors: true, code: causeCode || "network-error", retryable: causeCode === "EAI_AGAIN" }
        );
        if (wrapped.retryable && attempt < attempts - 1) {
          notifyRetry({ attempt, willRetry: true, error: wrapped });
          await new Promise((resolve) => setTimeout(resolve, retryDelay(attempt)));
          continue;
        }
        throw wrapped;
      }
    }
    throw new ModelClientError("Maximum number of attempts reached.", { code: "max-attempts" });
  }

  return { chat, endpoint };
}

