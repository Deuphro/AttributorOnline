/* scripts/chat/relayClient.test.mjs — le client navigateur du relais.

   Le runtime agent ne doit voir AUCUNE différence entre un endpoint direct et
   notre relais : même interface chat() -> {content, toolCalls, finishReason}.
   On exécute un faux relais HTTP (même contrat que chat/relay.js) et on vérifie
   le payload envoyé et la gestion des erreurs 400/500 côté client. */

import http from "node:http";
import { createRelayClient } from "./relayClient.mjs";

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

function startRelay(responder) {
  const requests = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        requests.push({ headers: req.headers, body });
        const out = responder(body);
        res.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(out.payload ?? out));
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, requests }));
  });
}

await test("envoie endpoint+clé+modèle+messages au relais et rend la réponse du provider", async () => {
  const relay = await startRelay(() => ({
    content: "réponse via relais",
    toolCalls: [{ id: "t1", name: "getState", arguments: "{}" }],
    finishReason: "tool_calls"
  }));
  try {
    const client = createRelayClient({
      relayUrl: `http://127.0.0.1:${relay.port}/api/llm/relay`,
      baseUrl: "https://albert.api.etalab.gouv.fr/v1",
      apiKey: "sk-secrete",
      model: "albert-x"
    });
    const out = await client.chat({
      messages: [{ role: "user", content: "bonjour" }],
      tools: [{ type: "function", function: { name: "getState" } }],
      jsonMode: true
    });
    eq(out.content, "réponse via relais");
    ok(out.toolCalls?.[0]?.name === "getState");

    const sent = relay.requests[0].body;
    eq(sent.baseUrl, "https://albert.api.etalab.gouv.fr/v1");
    eq(sent.apiKey, "sk-secrete");
    eq(sent.model, "albert-x");
    eq(sent.jsonMode, true);
    ok(Array.isArray(sent.tools));
    ok(sent.messages[0].content === "bonjour");
  } finally {
    relay.server.close();
  }
});

await test("une erreur HTTP du relais remonte avec son message, sans casser l'interface", async () => {
  const relay = await startRelay(() => ({
    status: 403,
    payload: { error: { message: "Cet hôte n'est pas autorisé par le relais." } }
  }));
  try {
    const client = createRelayClient({
      relayUrl: `http://127.0.0.1:${relay.port}/api/llm/relay`,
      baseUrl: "http://interne-attributor.fr/v1",
      model: "m"
    });
    await client.chat({ messages: [{ role: "user", content: "x" }] }).then(
      () => {
        throw new Error("devrait avoir jeté");
      },
      (error) => {
        ok(/n'est pas autorisé/.test(error.message), `message: ${error.message}`);
        eq(error.status, 403);
      }
    );
  } finally {
    relay.server.close();
  }
});

await test("sans messages → erreur claire côté client (pas de requête)", async () => {
  const relay = await startRelay(() => ({}));
  try {
    const client = createRelayClient({ relayUrl: `http://127.0.0.1:${relay.port}`, baseUrl: "http://localhost", model: "m" });
    await client.chat({ messages: [] }).then(
      () => {
        throw new Error("devrait avoir jeté");
      },
      (error) => ok(/messages/.test(error.message), error.message)
    );
    eq(relay.requests.length, 0, "aucun appel réseau sans messages");
  } finally {
    relay.server.close();
  }
});

process.exit(failures.length ? 1 : 0);
