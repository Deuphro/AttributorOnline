import { createKnowledgeClient } from "./knowledgeClient.mjs";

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
const eq = (actual, expected, message) => {
  if (actual !== expected) throw new Error(message || `${actual} != ${expected}`);
};

await test("envoie la question au endpoint documentation et retourne les sources", async () => {
  let request;
  const client = createKnowledgeClient({
    searchUrl: "/test/search",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        json: async () => ({ context: "doc excerpt", sources: [{ node: "trimmer" }], attributorSpecific: true })
      };
    }
  });
  const result = await client.retrieve("comment couper le signal ?");
  eq(request.url, "/test/search");
  eq(JSON.parse(request.options.body).question, "comment couper le signal ?");
  eq(result.context, "doc excerpt");
  eq(result.sources[0].node, "trimmer");
  eq(result.attributorSpecific, true);
});

await test("erreur serveur du RAG remonte explicitement", async () => {
  const client = createKnowledgeClient({
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: "Documentation unavailable." })
    })
  });
  let failed = false;
  try {
    await client.retrieve("question");
  } catch (error) {
    failed = error.message === "Documentation unavailable.";
  }
  eq(failed, true);
});

process.exit(failures.length ? 1 : 0);
