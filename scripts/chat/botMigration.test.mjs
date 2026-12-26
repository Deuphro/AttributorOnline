/* scripts/chat/botMigration.test.mjs — le bot serveur parle bien au client
   partagé OpenAI-compatible.

   Test d'acceptation de la migration A-2 : on démarre un VRAI endpoint
   /v1/chat/completions dans le processus, on pointe AI_BASE_URL dessus, puis
   on pilote un vrai AiBot (chat/bot.js, CommonJS) — `ask` (mode conversation)
   et `askAgent` (boucle agent avec propositions et verdicts). C'est le chemin
   exact qu'empruntera une room de chat en production. */

import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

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

/* Endpoint scripté : il renvoie des réponses dans l'ordre et note chaque
   requête (headers, corps) pour les assertions. */
function makeEndpoint(scripted) {
  const requests = [];
  let count = 0;
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        requests.push({ headers: req.headers, body });
        const content = scripted[Math.min(count, scripted.length - 1)];
        count++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port, requests });
    });
  });
}

await test("AiBot.ask répond via le ModelClient partagé (Bearer + model configurable)", async () => {
  const ep = await makeEndpoint(['Bonjour depuis le endpoint.']);
  const botPath = require.resolve("../../chat/bot.js");
  try {
    /* Instancie avec la config passée en option (c'est ainsi que server.js
       configure les bots), en pointant sur notre endpoint de test. */
    const { AiBot } = require("../../chat/bot.js");
    const bot = new AiBot({
      baseUrl: `http://127.0.0.1:${ep.port}`,
      apiKey: "sk-serveur",
      model: "modele-de-test"
    });
    const out = await bot.ask("salut");
    eq(out.answer, "Bonjour depuis le endpoint.");
    const first = ep.requests[0];
    eq(first.headers.authorization, "Bearer sk-serveur");
    eq(first.body.model, "modele-de-test");
    ok(first.body.messages.some((m) => m.role === "system"), "le system prompt part dans le corps");
  } finally {
    delete require.cache[botPath];
    ep.server.close();
  }
});

await test("les env AI_BASE_URL / AI_API_KEY / AI_MODEL sont lus à l'import", async () => {
  const botPath = require.resolve("../../chat/bot.js");
  process.env.AI_BASE_URL = "http://env.test:1234/v1";
  process.env.AI_API_KEY = "sk-env";
  process.env.AI_MODEL = "modele-env";
  try {
    delete require.cache[botPath];
    const { DEFAULT_BASE_URL, AI_API_KEY, DEFAULT_MODEL } = require("../../chat/bot.js");
    eq(DEFAULT_BASE_URL, "http://env.test:1234/v1");
    eq(AI_API_KEY, "sk-env");
    eq(DEFAULT_MODEL, "modele-env");
  } finally {
    process.env.AI_BASE_URL = "";
    process.env.AI_API_KEY = "";
    process.env.AI_MODEL = "";
    delete require.cache[botPath];
  }
});

await test("le fallback OLLAMA_URL (ancienne config) est converti en /v1", async () => {
  const botPath = require.resolve("../../chat/bot.js");
  process.env.AI_BASE_URL = "";
  process.env.AI_API_KEY = "";
  process.env.AI_MODEL = "";
  process.env.OLLAMA_URL = "http://localhost:11434/api/chat";
  try {
    delete require.cache[botPath];
    const { DEFAULT_BASE_URL, DEFAULT_MODEL } = require("../../chat/bot.js");
    eq(DEFAULT_BASE_URL, "http://localhost:11434/v1");
    eq(DEFAULT_MODEL, "qwen2.5-coder:3b");
  } finally {
    process.env.AI_BASE_URL = "";
    process.env.AI_API_KEY = "";
    process.env.AI_MODEL = "";
    delete process.env.OLLAMA_URL;
    delete require.cache[botPath];
  }
});

await test("AiBot.askAgent propose getState, attend le verdict, puis conclut", async () => {
  const ep = await makeEndpoint([
    '{"action":"getState","args":{}}',
    '{"answer":"J\'ai lu l\'état du flow."}'
  ]);
  try {
    const { AiBot } = require("../../chat/bot.js");
    const bot = new AiBot({
      baseUrl: `http://127.0.0.1:${ep.port}`,
      model: "modele-de-test"
    });
    const seen = [];
    const out = await bot.askAgent("Que vois-tu ?", {
      propose: async (action, args, summary) => {
        seen.push({ action, args, summary });
        return { approved: true, result: { ok: true, result: "état lu" } };
      }
    });
    ok(seen.length === 1, `une proposition attendue, reçu ${seen.length}`);
    eq(seen[0].action, "getState");
    ok(/J'ai lu l'état du flow/.test(out.answer), `réponse finale: ${out.answer}`);
    const jsonCall = ep.requests.find((r) => r.body["response_format"]?.type === "json_object");
    ok(jsonCall, "la boucle agent utilise bien le mode JSON contraint");
  } finally {
    ep.server.close();
  }
});

await test("AiBot.askAgent ajoute les extraits RAG et retourne les citations", async () => {
  const ep = await makeEndpoint(['{"answer":"The Trimmer cuts the signal to selected bounds."}']);
  try {
    const { AiBot } = require("../../chat/bot.js");
    const bot = new AiBot({
      baseUrl: `http://127.0.0.1:${ep.port}`,
      model: "modele-de-test",
      useDocs: true
    });
    const out = await bot.askAgent("How do I trim signal bounds?");
    ok(out.sources?.some((source) => source.node === "trimmer"), "la réponse cite la carte Trimmer");
    const prompt = ep.requests[0].body.messages[0].content;
    ok(prompt.includes('Node "trimmer"'), "l'extrait est joint au prompt");
  } finally {
    ep.server.close();
  }
});

await test("AiBot refuse une question Attributor sans source avant l'appel modèle", async () => {
  const ep = await makeEndpoint(['{"answer":"unsupported guess"}']);
  try {
    const { AiBot } = require("../../chat/bot.js");
    const bot = new AiBot({
      baseUrl: `http://127.0.0.1:${ep.port}`,
      model: "modele-de-test",
      useDocs: true
    });
    const out = await bot.ask("What is Attributor's release schedule for annual maintenance windows?");
    ok(/does not cover/.test(out.answer));
    eq(ep.requests.length, 0, "aucun appel au modèle sans extrait pour cette question");
  } finally {
    ep.server.close();
  }
});

process.exit(failures.length ? 1 : 0);
