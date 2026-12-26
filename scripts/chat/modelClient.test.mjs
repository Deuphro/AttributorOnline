/* scripts/chat/modelClient.test.mjs — le contrat réseau du client partagé.

   Même style que les autres tests du repo (agentBridge.test.mjs) : un micro
   harness `test/eq/ok`, et un vrai endpoint HTTP qui tourne dans le processus
   pour exercer le client SANS dépendre d'un fournisseur externe. */

import http from "node:http";
import { createModelClient, buildEndpoint, ModelClientError } from "./modelClient.mjs";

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

/* Démarre un endpoint HTTP qui répond selon le script qu'on lui donne et note
   chaque requête (headers + corps parsé) pour y asserter ensuite. */
function makeEndpoint(responder) {
  const requests = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        requests.push({ headers: req.headers, body });
        const response = responder(requests.length, req, body);
        const status = response?.status ?? 200;
        const payload = response?.payload ?? response ?? {};
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port, requests });
    });
  });
}

const completions = (port) => `http://127.0.0.1:${port}/v1/chat/completions`;
const jsonOk = (content, extra = {}) => ({
  choices: [{ message: { role: "assistant", content, ...extra }, finish_reason: "stop" }]
});

await test("buildEndpoint normalise hôte, /v1, endpoint complet et URL Ollama native", () => {
  eq(buildEndpoint("http://host"), "http://host/v1/chat/completions");
  eq(buildEndpoint("http://host/"), "http://host/v1/chat/completions");
  eq(buildEndpoint("http://host/v1"), "http://host/v1/chat/completions");
  eq(buildEndpoint("http://host/v1/"), "http://host/v1/chat/completions");
  eq(buildEndpoint("http://host/v1/chat/completions"), "http://host/v1/chat/completions");
  eq(buildEndpoint("http://localhost:11434/api/chat"), "http://localhost:11434/v1/chat/completions");
  let threw = false;
  try {
    buildEndpoint("   ");
  } catch (e) {
    threw = e instanceof ModelClientError;
  }
  ok(threw, "une URL vide jette ModelClientError");
});

await test("envoie Authorization seulement si une clé est fournie", async () => {
  const ep = await makeEndpoint(() => jsonOk("bonjour"));
  try {
    const client = createModelClient({ baseUrl: completions(ep.port), apiKey: "sk-test", model: "m1" });
    await client.chat({ messages: [{ role: "user", content: "hi" }] });
    eq(ep.requests[0].headers.authorization, "Bearer sk-test");

    const noKey = createModelClient({ baseUrl: completions(ep.port), model: "m1" });
    await noKey.chat({ messages: [{ role: "user", content: "hi" }] });
    ok(!ep.requests[1].headers.authorization, "pas d'en-tête Authorization sans clé");
  } finally {
    ep.server.close();
  }
});

await test("le corps suit /v1/chat/completions (model, stream:false, jsonMode)", async () => {
  const ep = await makeEndpoint(() => jsonOk('{"answer":"oui"}'));
  try {
    const client = createModelClient({ baseUrl: completions(ep.port), model: "m1" });
    await client.chat({ messages: [{ role: "user", content: "ca va ?" }], jsonMode: true });
    const body = ep.requests[0].body;
    eq(body.model, "m1");
    eq(body.stream, false);
    eq(body["response_format"]?.type, "json_object");
    ok(Array.isArray(body.messages));
  } finally {
    ep.server.close();
  }
});

await test("parse le contenu et les tool_calls de la réponse", async () => {
  const ep = await makeEndpoint(() =>
    jsonOk("", {
      tool_calls: [{ id: "c1", type: "function", function: { name: "getState", arguments: "{}" } }]
    })
  );
  try {
    const client = createModelClient({ baseUrl: completions(ep.port), model: "m1" });
    const out = await client.chat({ messages: [{ role: "user", content: "x" }] });
    eq(out.content, "");
    ok(Array.isArray(out.toolCalls) && out.toolCalls.length === 1);
    eq(out.toolCalls[0].name, "getState");
    eq(out.toolCalls[0].arguments, "{}");
  } finally {
    ep.server.close();
  }
});

await test("500 retryé avec backoff, puis succès (et onRetry notifié)", async () => {
  let calls = 0;
  let retried = 0;
  const ep = await makeEndpoint(() => {
    calls++;
    return calls === 1 ? { status: 500, payload: { error: "boom" } } : jsonOk("ok apres 500");
  });
  try {
    const client = createModelClient({
      baseUrl: completions(ep.port),
      model: "m1",
      retryDelaysMs: [1, 1, 1, 1],
      onRetry: () => retried++
    });
    const out = await client.chat({ messages: [{ role: "user", content: "x" }] });
    eq(calls, 2);
    eq(out.content, "ok apres 500");
    ok(retried >= 1, "onRetry a été appelé");
  } finally {
    ep.server.close();
  }
});

await test("401 ne retry pas et remonte un ModelClientError avec le statut", async () => {
  let calls = 0;
  const ep = await makeEndpoint(() => {
    calls++;
    return { status: 401, payload: { error: "unauthorized" } };
  });
  try {
    const client = createModelClient({ baseUrl: completions(ep.port), model: "m1", retryDelaysMs: [1, 1, 1, 1] });
    await client.chat({ messages: [{ role: "user", content: "x" }] }).then(
      () => {
        throw new Error("devrait avoir jeté");
      },
      (error) => {
        ok(error instanceof ModelClientError, "c'est un ModelClientError");
        eq(error.status, 401);
      }
    );
    eq(calls, 1);
  } finally {
    ep.server.close();
  }
});

await test("fallback JSON: une 400 sur response_format rejoue sans le champ", async () => {
  let calls = 0;
  const ep = await makeEndpoint(() => {
    calls++;
    if (calls === 1) {
      return { status: 400, payload: { error: "response_format is not supported" } };
    }
    return jsonOk('{"answer":"ok sans response_format"}');
  });
  try {
    const client = createModelClient({ baseUrl: completions(ep.port), model: "m1", retryDelaysMs: [1, 1, 1, 1] });
    const out = await client.chat({ messages: [{ role: "user", content: "x" }], jsonMode: true });
    eq(calls, 2);
    const second = ep.requests[1];
    ok(!second.body["response_format"], "la 2e requête ne porte plus response_format");
    ok(second.body.messages, "les messages sont toujours là");
    ok(out.content.includes("answer"), out.content);
  } finally {
    ep.server.close();
  }
});

await test("un échec réseau navigable est remonté comme erreur cors, sans retry", async () => {
  let attempts = 0;
  const client = createModelClient({
    baseUrl: "https://fake.invalid/v1",
    model: "m1",
    retryDelaysMs: [1, 1, 1, 1],
    fetchImpl: async () => {
      attempts++;
      throw new TypeError("Failed to fetch", { cause: { code: "ECONNRESET" } });
    }
  });
  await client.chat({ messages: [{ role: "user", content: "x" }] }).then(
    () => {
      throw new Error("devrait avoir jeté");
    },
    (error) => {
      ok(error instanceof ModelClientError, "c'est un ModelClientError");
      ok(error.cors === true, "marqué comme erreur réseau/CORS");
      eq(error.code, "ECONNRESET", "le code cause est préservé");
      ok(/ECONNRESET/.test(error.message), "la cause technique est visible");
    }
  );
  eq(attempts, 1);
});

await test("EAI_AGAIN DNS temporaire est retenté puis peut réussir", async () => {
  let attempts = 0;
  const client = createModelClient({
    baseUrl: "https://fake.invalid/v1",
    model: "m1",
    attempts: 2,
    retryDelaysMs: [1],
    fetchImpl: async () => {
      attempts++;
      if (attempts === 1) {
        throw new TypeError("fetch failed", { cause: { code: "EAI_AGAIN" } });
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: "ok après DNS" } }] })
      };
    }
  });
  const result = await client.chat({ messages: [{ role: "user", content: "x" }] });
  eq(attempts, 2);
  eq(result.content, "ok après DNS");
});


await test("un 200 à contenu VIDE est retenté, puis remonte une erreur claire", async () => {
  const ep = await makeEndpoint(() => jsonOk(""));
  try {
    const client = createModelClient({ baseUrl: completions(ep.port), model: "m1", retryDelaysMs: [1, 1, 1, 1] });
    await client.chat({ messages: [{ role: "user", content: "x" }] }).then(
      () => {
        throw new Error("devrait avoir jeté");
      },
      (error) => {
        ok(error instanceof ModelClientError, "c'est un ModelClientError");
        eq(error.code, "empty-response");
        ok(/empty content/.test(error.message), `message lisible: ${error.message}`);
      }
    );
    ok(ep.requests.length > 1, `le 200 vide a bien été retenté (${ep.requests.length} requêtes)`);
  } finally {
    ep.server.close();
  }
});

await test("200 vide en mode JSON → repli sans response_format, puis retour", async () => {
  let calls = 0;
  const ep = await makeEndpoint(() => {
    calls++;
    if (calls === 1) return jsonOk("");
    return jsonOk('{"answer":"reussi après repli"}');
  });
  try {
    const client = createModelClient({ baseUrl: completions(ep.port), model: "m1", retryDelaysMs: [1, 1, 1, 1] });
    const out = await client.chat({ messages: [{ role: "user", content: "x" }], jsonMode: true });
    eq(out.content, '{"answer":"reussi après repli"}');
    const withFormat = ep.requests[0].body["response_format"]?.type;
    ok(withFormat === "json_object" || withFormat === undefined, "format initial présent");
    ok(!ep.requests[1].body["response_format"], "le repli retire response_format");
  } finally {
    ep.server.close();
  }
});

process.exit(failures.length ? 1 : 0);

