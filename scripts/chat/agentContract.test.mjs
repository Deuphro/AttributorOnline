/* scripts/chat/agentContract.test.mjs — le contrat ne doit pas dériver.

   Le registre des actions vit en DEUX endroits par nécessité d'architecture :
   - chat/tools.js (CJS serveur, non servi au navigateur) ;
   - scripts/chat/agentContract.mjs (ESM partagé, y compris navigateur BYOK).

   Le repo refuse le drift des contrats (cf. nodeWiring.test.mjs). Ce test relit
   le fichier serveur et compare méthodiquement les clés avec le contrat ESM :
   si quelqu'un ajoute une action côté serveur sans la déclarer dans le contrat
   (ou l'inverse), le test rougit. */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  TOOLS,
  NODE_TYPES,
  validateAction,
  summarizeAction,
  toolsDescription,
  extractJson,
  compactContext
} from "./agentContract.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverTools = readFileSync(path.join(here, "..", "..", "chat", "tools.js"), "utf8");
const serverPrompts = readFileSync(path.join(here, "..", "..", "chat", "prompts.js"), "utf8");
const require = createRequire(import.meta.url);
const { agentSystemPrompt: serverAgentSystemPrompt } = require("../../chat/prompts.js");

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

/* Extrait les clés d'un objet littéral `const X = { ... \n};`. */
function objectKeys(source, name) {
  const match = source.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\n\\};`));
  if (!match) throw new Error(`const ${name} introuvable dans le fichier serveur`);
  return [...match[1].matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]);
}

const serverToolKeys = objectKeys(serverTools, "TOOLS");
const serverNodeTypeKeys = objectKeys(serverTools, "NODE_TYPES");

await test("les actions du contrat copient EXACTEMENT le registre serveur", () => {
  const contractKeys = Object.keys(TOOLS).sort();
  eq(contractKeys.join(","), serverToolKeys.slice().sort().join(","));
  for (const name of Object.keys(TOOLS)) {
    ok(typeof TOOLS[name].validate === "function", `${name}: validate manquant`);
    ok(typeof TOOLS[name].summarize === "function", `${name}: summarize manquant`);
    if (name !== "getState" && name !== "arrange") {
      ok(Object.keys(TOOLS[name].args).length > 0, `${name}: devrait déclarer des args`);
    }
  }
});

await test("les types de nœuds du contrat copient EXACTEMENT le registre serveur", () => {
  const contractKeys = Object.keys(NODE_TYPES).sort();
  eq(contractKeys.join(","), serverNodeTypeKeys.slice().sort().join(","));
});

await test("le prompt serveur et le contrat listent les mêmes actions", () => {
  const contractDesc = toolsDescription();
  const generatedServerPrompt = serverAgentSystemPrompt("test");
  for (const name of Object.keys(TOOLS)) {
    ok(contractDesc.includes(name), `la description du contrat oublie l'action ${name}`);
    ok(generatedServerPrompt.includes(name), `le prompt serveur oublie l'action ${name}`);
  }
  ok(serverPrompts.includes("RESPONSE FORMAT"), "le prompt serveur garde son format JSON");
});

await test("validateAction feuilles identiques (action inconnue, type inconnu, args manquants)", () => {
  eq(validateAction("hack", {}).ok, false);
  eq(validateAction("createNode", { type: "nope" }).ok, false);
  eq(validateAction("createNode", null).ok, false);
  eq(validateAction("connect", { from: "A", to: "B", out: 0, in: 0 }).ok, true);
  eq(validateAction("createNode", { type: "peakPicking" }).ok, true);
  eq(validateAction("createNode", { type: "peakPicking", title: "Peak" }).ok, true);
  eq(validateAction("connect", { from: "A", to: "B", extra: true }).ok, false);
  eq(validateAction("configureNode", { node: "Sankey", settings: { sortMode: "mass" } }).ok, true);
  eq(validateAction("configureNode", { node: "Sankey", settings: { arbitrary: "value" } }).ok, false);
  eq(validateAction("getState", {}).ok, true);
});

await test("summarizeAction et extractJson se comportent comme le serveur", () => {
  ok(/Wire/.test(summarizeAction("connect", { from: "A", to: "B" })));
  const obj = extractJson("pouet\n```json\n{\"action\":\"getState\",\"args\":{}}\n```\nfin");
  ok(obj && obj.action === "getState", "extrait l'objet malgré code fences");
  eq(extractJson("pas de json"), null);
  eq(extractJson("{\"action\":\"x\""), null);
});

await test("compactContext garde le system et les messages récents, résume les anciens", () => {
  const messages = [
    { role: "system", content: "SYS" },
    { role: "user", content: "question initiale" },
    { role: "assistant", content: '{"action":"getState","args":{}}' },
    { role: "user", content: 'Action "Read the flow state (nodes and links)" executed successfully. Result: {"ok":true}' },
    { role: "assistant", content: '{"action":"createNode","args":{"type":"peakPicking","title":"Peak"}}' },
    { role: "user", content: 'Action "Create a node" executed successfully. Result: {"ok":true}' }
  ];
  const out = compactContext(messages, { keepRecent: 2, maxOlderChars: 2000 });
  eq(out[0].content, "SYS", "le system prompt est préservé");
  ok(out.length < messages.length, "l'historique a été réduit");
  /* les 2 derniers messages restent verbatim : messages[4] (JSON createNode)
     et messages[5] (feedback). Avec keepRecent=2 ils sont les messages[1] et
     [2] du résultat (après le system en [0]). */
  ok(String(out[out.length - 3].content).includes('{"action":"createNode"'), "le JSON d'action récent est conservé en entier");
  ok(String(out[out.length - 2].content).includes("Create a node") && String(out[out.length - 2].content).includes("Result"), "le feedback récent est conservé en entier");
  ok(out[out.length - 1].role === "user" && out[out.length - 1].content.startsWith("Here is a history summary"), "le résumé est un message user en fin");
  ok(out[out.length - 1].content.includes("getState"), "le résumé mentionne l'action ancienne résumée");
});

await test("compactContext résume aussi les feedbacks texte (JSON de résultat jeté)", () => {
  const big = "x".repeat(40000); // imite un getState qui renvoie tout le flow
  const messages = [
    { role: "system", content: "SYS" },
    { role: "user", content: "build" },
    { role: "assistant", content: '{"action":"getState","args":{}}' },
    { role: "user", content: `Action "Read the flow state" executed successfully. Result: {"nodes":["a","b","c"],"blob":"${big}"}` },
    { role: "assistant", content: '{"action":"createNode","args":{}}' },
    { role: "user", content: 'Action "Create a node" executed successfully. Result: {"ok":true}' }
  ];
  const out = compactContext(messages, { keepRecent: 1 });
  const totalChars = JSON.stringify(out).length;
  ok(totalChars < 5000, `le résultat compacté doit rester petit (${totalChars} octets) — le blob de 40k a été jeté`);
  ok(out[out.length - 1].content.includes("getState"), "l'action getState est résumée");
});

await test("compactContext tronque un message récent géant (gardé verbatim sinon)", () => {
  const messages = [
    { role: "system", content: "SYS" },
    { role: "user", content: "question" },
    { role: "assistant", content: "y".repeat(50000) }
  ];
  const out = compactContext(messages, { keepRecent: 4, maxContentLength: 8000 });
  ok(out[2].content.length <= 8100, `le contenu géant est tronqué à maxContentLength (${out[2].content.length})`);
  ok(out[2].content.startsWith("yyy"), "le début du message géant est conservé");
});

await test("compactContext laisse passer un petit historique sans le déformer", () => {
  const messages = [
    { role: "system", content: "SYS" },
    { role: "user", content: "bonjour" },
    { role: "assistant", content: '{"answer":"Bonjour !"}' }
  ];
  const out = compactContext(messages, { keepRecent: 4 });
  eq(JSON.stringify(out), JSON.stringify(messages), "pas de résumé, pas de note, contenu intact");
});

process.exit(failures.length ? 1 : 0);
