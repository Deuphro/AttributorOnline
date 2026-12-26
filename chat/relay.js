/* chat/relay.js — le relais LLM côté serveur.

   Chaque utilisateur a SA clé et SON endpoint (Ollama local, Albert DINUM,
   OpenAI, n'importe quel /v1/chat/completions). Le navigateur ne peut pas les
   appeler (CORS), donc il POSTe ici et NOTRE serveur relaie. Ce fichier est la
   seule différence avec le BYOK direct : le protocole, les retries et le
   fallback JSON restent dans le ModelClient partagé (scripts/chat/modelClient.mjs).

   Règle de confidentialité : la clé et le contenu des messages ne sont NI
   stockés, NI journalisés, NI attachés à la session. Le relais n'a pas de
   mémoire : une requête = un appel. Seul le hostname est loggé (pour le support).

   Sécurité (SSRF) : l'hôte cible doit être dans l'allowlist. Par défaut ce sont
   les providers publics connus + loopback (Ollama local). Tout ce qui n'y est
   pas est refusé avec HTTP 403, sauf si AI_RELAY_ALLOWED_HOSTS ajoute des hôtes
   (liste séparée par des virgules) ou vaut "*" (TOUT autoriser — seulement pour
   un usage isolé en local). */

const MODEL_CLIENT_URL = "../scripts/chat/modelClient.mjs";

const DEFAULT_TIMEOUT_MS = 120000;
/* Deux tentatives serveur max (retries courts) : assez pour un endpoint qui
   rechute une fois, sans faire patienter l'utilisateur 30 s pour une panne. */
const RELAY_ATTEMPTS = 2;
const RELAY_RETRY_DELAYS = [400, 1100];

/* Providers publics autorisés. Un hôte exact OU un sous-domaine (api.openai.com
   passe par openai.com). L'écosystème Albert/DINUM passe par etalab.gouv.fr. */
const DEFAULT_HOST_SUFFIXES = [
  "openai.com",
  "anthropic.com",
  "groq.com",
  "openrouter.ai",
  "mistral.ai",
  "deepseek.com",
  "googleapis.com",
  "generativelanguage.googleapis.com",
  "cohere.com",
  "together.ai",
  "fireworks.ai",
  "x.ai",
  "perplexity.ai",
  "ai21.com",
  "azure.com",
  "azure-api.net",
  "amazonaws.com",
  "etalab.gouv.fr"
];

function parseAllowlistEnv() {
  const raw = String(process.env.AI_RELAY_ALLOWED_HOSTS || "").trim();
  if (!raw || raw === "*") return { wildcard: raw === "*", hosts: new Set() };
  return { wildcard: false, hosts: new Set(raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) };
}
const allowlistEnv = parseAllowlistEnv();

function isLoopbackIp(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (h === "localhost" || h === "127.0.0.1" || h === "::1") return true;
  return /^127\./.test(h);
}

function hostAllowed(endpoint) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return { allowed: false, reason: "Invalid endpoint URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { allowed: false, reason: "Only http:// and https:// are accepted." };
  }
  if (isLoopbackIp(url.hostname)) return { allowed: true, hostname: url.hostname };
  if (allowlistEnv.wildcard) return { allowed: true, hostname: url.hostname };
  const h = url.hostname.toLowerCase();
  if (allowlistEnv.hosts.size && [...allowlistEnv.hosts].some((e) => h === e || h.endsWith("." + e))) {
    return { allowed: true, hostname: url.hostname };
  }
  if (DEFAULT_HOST_SUFFIXES.some((e) => h === e || h.endsWith("." + e))) {
    return { allowed: true, hostname: url.hostname };
  }
  return {
    allowed: false,
    reason:
      "This endpoint host is not allowed by the relay. Add it via the AI_RELAY_ALLOWED_HOSTS variable (comma-separated) or set it to \"*\" for local use only."
  };
}


/* Rate limit simple par IP, en mémoire (fenêtre glissante de 60 s). Ce n'est
   pas un pare-feu : juste un garde-fou pour ne pas relaier des centaines de
   requêtes d'une seule adresse vers un endpoint tiers. */
let rateBuckets = new Map();
function rateLimit(ip) {
  const limit = Number(process.env.AI_RELAY_RATE_LIMIT) || 30;
  const windowMs = 60000;
  const now = Date.now();
  const bucket = (rateBuckets.get(ip) || []).filter((t) => now - t < windowMs);
  if (bucket.length >= limit) {
    rateBuckets.set(ip, bucket);
    return true;
  }
  bucket.push(now);
  rateBuckets.set(ip, bucket);
  if (rateBuckets.size > 1000) {
    rateBuckets = new Map();
  }
  return false;
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const limit = 1024 * 1024;
    let rejected = false;
    req.on("data", (c) => {
      if (rejected) return;
      size += c.length;
      if (size > limit) {
        rejected = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(rejected ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(""));
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

async function handleRelay(req, res, { config = {} } = {}) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: { message: "Method Not Allowed." } });
  }

  if (String(req.headers["content-type"] || "").indexOf("application/json") === -1) {
    return sendJson(res, 400, { error: { message: "Content-Type must be application/json." } });
  }

  const ip =
    config.ip ||
    String(req.headers["x-forwarded-for"] || "").split(",")[0]?.trim() ||
    req.socket.remoteAddress ||
    "?";
  if (rateLimit(ip)) {
    return sendJson(res, 429, { error: { message: "Too many relay requests. Try again in a minute." } });
  }

  let body;
  try {
    const raw = await readBody(req);
    if (raw === null) {
      return sendJson(res, 413, { error: { message: "Request body too large." } });
    }
    body = JSON.parse(raw);
  } catch {
    return sendJson(res, 400, { error: { message: "Invalid JSON body." } });
  }

  const baseUrl = String(body?.baseUrl || "").trim();
  const apiKey = String(body?.apiKey || "").trim();
  const model = String(body?.model || "").trim();
  const messages = body?.messages;

  if (!baseUrl || !model) {
    return sendJson(res, 400, { error: { message: "baseUrl and model are required." } });
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    return sendJson(res, 400, { error: { message: "messages must be a non-empty array." } });
  }

  const { buildEndpoint } = await import(MODEL_CLIENT_URL);
  let endpoint;
  try {
    endpoint = buildEndpoint(baseUrl);
  } catch (e) {
    return sendJson(res, 400, { error: { message: e?.message || "invalid baseUrl." } });
  }
  const check = hostAllowed(endpoint);
  if (!check.allowed) {
    return sendJson(res, 403, { error: { message: check.reason } });
  }

  console.log(`[Relay] ${check.hostname} (${model})`);

  const { createModelClient } = await import(MODEL_CLIENT_URL);
  const client = createModelClient({
    baseUrl: endpoint,
    apiKey,
    model,
    timeoutMs: Number(body?.timeoutMs) || DEFAULT_TIMEOUT_MS,
    attempts: RELAY_ATTEMPTS,
    retryDelaysMs: RELAY_RETRY_DELAYS
  });

  try {
    const out = await client.chat({
      messages,
      tools: Array.isArray(body?.tools) && body.tools.length ? body.tools : null,
      toolChoice: body?.toolChoice || "auto",
      jsonMode: Boolean(body?.jsonMode)
    });
    sendJson(res, 200, { content: out.content, toolCalls: out.toolCalls, finishReason: out.finishReason });
  } catch (error) {
    const status = error?.status && error.status >= 400 && error.status < 600 ? error.status : null;
    const relayNetworkFailure = Boolean(error?.cors);
    const message = relayNetworkFailure
      ? `The Attributor relay server could not connect to ${check.hostname}${error?.code ? ` (${error.code})` : ""}. Check DNS, outbound HTTPS/TLS, and firewall or proxy rules on the server.`
      : error?.message || "Relay error.";
    sendJson(res, status || (error?.cors ? 502 : 500), {
      error: {
        message,
        status: error?.status || null,
        retryable: Boolean(error?.retryable),
        cors: relayNetworkFailure ? false : Boolean(error?.cors),
        code: error?.code || null
      }
    });
  }
}

module.exports = { handleRelay, hostAllowed, rateLimit };
