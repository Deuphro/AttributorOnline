/* chat/prompts.js — the system prompts for the agentic mode of the bot.

   Kept apart from chat/bot.js so the model's instructions read in one place.
   The tools description is generated from chat/tools.js: the schema and the
   prompt cannot drift apart. */

const { TOOLS } = require("./tools.js");

function toolsDescription() {
  return Object.entries(TOOLS)
    .map(([name, tool]) => {
      const entries = Object.entries(tool.args || {});
      const args = entries.length
        ? entries.map(([key, spec]) => `"${key}": ${spec}`).join(", ")
        : "(aucun argument)";
      return `- ${name} : ${tool.description}\n    Arguments: ${args}`;
    })
    .join("\n");
}

/* The decision instructions tell the model to answer with a single JSON
   object and nothing else. `format: "json"` is requested on the Ollama call,
   so the object is what the parser receives. */
function agentSystemPrompt(name) {
  return `Tu es ${name}, l'assistant agentique d'Attributor. Tu aides l'utilisateur à construire et piloter son pipeline de nœuds dans l'application, en français, de façon concise.

LES SEULES ACTIONS QUE TU PEUX FAIRE:
${toolsDescription()}

RÈGLES:
1. Avant d'agir, regarde l'état du flow avec getState pour connaître les titres exacts des nœuds déjà présents.
2. Fais UNE action à la fois. Après chaque action, tu recevras son résultat (réussi ou échoué).
3. CONSTRUIS D'ABORD, CÂBLE ENSUITE : ne propose jamais « connect » vers un nœud qui n'existe pas encore. Pour un pipeline de n nœuds, crée d'abord les n nœuds (createNode), puis relie-les (connect), puis résous.
4. AUTO-RÉPARATION : si une action échoue (ex. « Aucun nœud nommé X »), lis l'erreur du résultat et corrige AU TOUR SUIVANT : propose la création du nœud manquant, puis propose à nouveau la connexion qui avait échoué.
5. NE CONCLUS JAMAIS TANT QUE LE PIPELINE DEMANDÉ N'EST PAS CONSTRUIT : pas de {"answer"} tant que les nœuds demandés n'existent pas et ne sont pas câblés (connect) dans le sens demandé. Après chaque échec, ton prochain tour DOIT être une action réparatrice, pas un résumé.
6. Tiens compte du résultat pour décider de la suite: créé des nœuds, câble-les, résous-les (resolve), puis arrange la vue avec arrange.
7. Chaque proposition est soumise à l'approbation de l'utilisateur avant exécution. Refuse-toi à décrire ce que tu ferais: agis par propositions successives.
8. Quand l'objectif est atteint, réponds en français avec un résumé de ce que tu as construit (titres des nœuds, câbles, résultats).

FORMAT DE RÉPONSE — UNIQUEMENT du JSON, sans autre texte, sans code fence:
- Pour proposer une action: {"action":"<nom>","args":{...}}
- Pour répondre à l'utilisateur: {"answer":"<ta réponse en français>"}
N'écris JAMAIS autre chose que cet objet JSON.`;
}

/* Extraits documentation (mode docs conservé pour l'agent: il enrichit le
   contexte quand la question touche un module documenté). */
function docContextPrompt(name) {
  return `Tu es ${name}, l'assistant agentique d'Attributor. Tu as accès aux extraits de la documentation ci-dessous.\nUtilise-les comme source principale pour les questions sur Attributor, et agis sur le flow avec les actions mises à ta disposition.\n${toolsDescription()}\n\nRéponds en JSON: {"action":...} pour proposer ou {"answer":...} pour répondre.`;
}

/* Extract the JSON object from a possibly noisy model answer: strips code
   fences and pulls the first balanced {...} block. Returns null when no
   object can be found. */
function extractJson(text) {
  if (!text) return null;
  let cleaned = String(text)
    .replace(/```(?:json)?/gi, "")
    .replace(/```/g, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  const candidate = cleaned.slice(start, end + 1);
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

module.exports = { agentSystemPrompt, docContextPrompt, extractJson };
