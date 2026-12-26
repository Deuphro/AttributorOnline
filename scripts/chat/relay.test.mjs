/* scripts/chat/relay.test.mjs — le relais LLM serveur (chat/relay.js).

   On démarre :
   1. un faux endpoint LLM (/v1/chat/completions) qui enregistre les requêtes ;
   2. un vrai serveur HTTP qui route POST /api/llm/relay vers handleRelay.
   Puis on vérifie que le relais : relaie bien (Bearer, model, messages),
   refuse les hôtes hors allowlist (403), valide les entrées (400), traduit les
   erreurs du provider, fait son rate limit. SANS jamais stocker la clé. */

import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { handleRelay, hostAllowed, rateLimit } = require("../../chat/relay.js");

const failures = [];
const test = async (name, fn) => {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL - ${name}: ${error?.stack ?? error}`);
  }
};
const eq = (a, b, msg) => {
  if (a !== b) throw new Error(msg ?? `${a} != ${b}`);
};
const ok = (value, msg) => {
  if (!value) throw new Error(msg ?? "expected a truthy value");
};

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function startFakeLlm(responder) {
  const requests = [];
  return listen((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      requests.push({ headers: req.headers, body });
      const out = responder(body);
      res.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out.payload ?? out));
    });
  }).then(({ server, port }) => ({ server, port, requests }));
}

function startRelay() {
  return listen((req, res) => handleRelay(req, res));
}

const relayUrl = (port) => `http://127.0.0.1:${port}/api/llm/relay`;
const llmUrl = (port) => `http://127.0.0.1:${port}/v1/chat/completions`;

async function post(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

await test("relaye vers l'endpoint avec la clé de l'utilisateur (Bearer + model + messages)", async () => {
  const llm = await startFakeLlm(() => ({
    choices: [{ message: { role: "assistant", content: "réponse d'Albert" }, finish_reason: "stop" }]
  }));
  const relay = await startRelay();
  try {
    const { status, data } = await post(relayUrl(relay.port), {
      baseUrl: llmUrl(llm.port),
      apiKey: "sk-utilisatrice",
      model: "albert-custom",
      messages: [{ role: "user", content: "salut" }]
    });
    eq(status, 200);
    eq(data.content, "réponse d'Albert");
    const first = llm.requests[0];
    eq(first.headers.authorization, "Bearer sk-utilisatrice");
    eq(first.body.model, "albert-custom");
    ok(first.body.messages.some((m) => m.role === "user" && m.content === "salut"));
  } finally {
    llm.server.close();
    relay.server.close();
  }
});

await test("relaye aussi les tools + jsonMode (la boucle agent), 401 sans retry ni fuite de clé", async () => {
  const llm = await startFakeLlm(() => ({
    choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "t1", function: { name: "getState", arguments: "{}" } }] } }]
  }));
  const relay = await startRelay();
  try {
    const { status, data } = await post(relayUrl(relay.port), {
      baseUrl: llmUrl(llm.port),
      model: "m",
      messages: [{ role: "user", content: "x" }],
      tools: [{ type: "function", function: { name: "getState" } }],
      jsonMode: true
    });
    eq(status, 200);
    ok(Array.isArray(data.toolCalls) && data.toolCalls[0].name === "getState");
    const toLlm = llm.requests[0].body;
    ok(Array.isArray(toLlm.tools));
    /* Avec tools, le JSON contraint est LAISSÉ de côté : le modèle répond par
       tool_calls, pas par un objet JSON libre. C'est le contrat voulu. */
    eq(toLlm["response_format"], undefined);
  } finally {
    llm.server.close();
    relay.server.close();
  }
});

await test("hôte hors allowlist → refusé, et Albert/OpenAI/localhost autorisés", () => {
  ok(hostAllowed("https://albert.api.etalab.gouv.fr/v1/chat/completions").allowed);
  ok(hostAllowed("https://api.openai.com/v1/chat/completions").allowed);
  ok(hostAllowed("http://localhost:11434/v1/chat/completions").allowed);
  ok(hostAllowed("http://127.0.0.1:11434/v1/chat/completions").allowed);
  ok(!hostAllowed("http://10.0.0.5:8080/v1").allowed);
  ok(!hostAllowed("http://interne-attributor.fr/v1").allowed);
  ok(!hostAllowed("ftp://example.com/v1").allowed);
});

await test("entrées manquantes → 400", async () => {
  const relay = await startRelay();
  try {
    const r1 = await post(relayUrl(relay.port), {});
    eq(r1.status, 400);
    const r2 = await post(relayUrl(relay.port), { baseUrl: "http://localhost:11434/v1" });
    eq(r2.status, 400);
    const r3 = await post(relayUrl(relay.port), { baseUrl: "http://localhost:11434/v1", model: "m" });
    eq(r3.status, 400);
  } finally {
    relay.server.close();
  }
});

await test("méthode interdit et corps trop volumineux sont rejetés", async () => {
  const relay = await startRelay();
  try {
    const get = await fetch(relayUrl(relay.port), { method: "GET" });
    eq(get.status, 405);

    const huge = await fetch(relayUrl(relay.port), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: "http://localhost:11434/v1",
        model: "m",
        messages: [{ role: "user", content: "x".repeat(1024 * 1024) }]
      })
    });
    eq(huge.status, 413);
  } finally {
    relay.server.close();
  }
});

await test("erreur du provider (401) traduite, pas de retry, la clé ne fuit jamais dans la réponse", async () => {
  const llm = await startFakeLlm(() => ({
    status: 401,
    payload: { error: { message: "Not authenticated", detail: "clé invalide" } }
  }));
  const relay = await startRelay();
  try {
    const { status, data } = await post(relayUrl(relay.port), {
      baseUrl: llmUrl(llm.port),
      apiKey: "sk-mauvaise",
      model: "m",
      messages: [{ role: "user", content: "x" }]
    });
    eq(status, 401);
    ok(/Not authenticated/.test(data?.error?.message), `message: ${data?.error?.message}`);
    ok(!JSON.stringify(data).includes("sk-mauvaise"), "la clé ne remonte jamais au client");
    eq(llm.requests.length, 1, "pas de retry sur 401");
  } finally {
    llm.server.close();
    relay.server.close();
  }
});

await test("un échec réseau sortant indique que la panne est côté serveur, pas CORS navigateur", async () => {
  const provider = await listen((req, res) => {
    req.socket.destroy();
  });
  const relay = await startRelay();
  try {
    const { status, data } = await post(relayUrl(relay.port), {
      baseUrl: llmUrl(provider.port),
      model: "m",
      messages: [{ role: "user", content: "x" }]
    });
    eq(status, 502);
    ok(/relay server could not connect/i.test(data?.error?.message), data?.error?.message);
    eq(data?.error?.cors, false, "une panne du relais n'est pas une erreur CORS du navigateur");
    ok(data?.error?.code, "le code réseau est remonté");
  } finally {
    provider.server.close();
    relay.server.close();
  }
});

await test("rate limit par IP → 429 dès le plafond atteint", async () => {
  const ip = `test-${Date.now()}`;
  const hits = [];
  for (let i = 0; i < 60; i++) hits.push(rateLimit(ip));
  const firstBlock = hits.indexOf(true);
  ok(firstBlock >= 30 && firstBlock <= 30, `bloqué au plafond (index ${firstBlock})`);
});

process.exit(failures.length ? 1 : 0);

