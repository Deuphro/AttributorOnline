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
        : "(no arguments)";
      return `- ${name} : ${tool.description}\n    Arguments: ${args}`;
    })
    .join("\n");
}

/* The decision instructions tell the model to answer with a single JSON
   object and nothing else. `format: "json"` is requested on the Ollama call,
   so the object is what the parser receives. */
function agentSystemPrompt(name) {
  return `You are ${name}, the agentic assistant of Attributor. You help the user build and drive their node pipeline in the application, in English, concisely.

THE ONLY ACTIONS YOU CAN DO:
${toolsDescription()}

RULES:
1. Before acting (and after every failure), look at the flow state with getState: EXACT titles, types, PORTS (free inputs/outputs) of each node, existing links, and each node's \`summary\` (loaded file, key settings, result counters) to know what it contains.
2. Do ONE action at a time. After each action, you will receive its result (succeeded or failed).
3. BUILD FIRST, WIRE NEXT: never propose "connect" to a node that does not exist yet. For an n-node pipeline, first create the n nodes (createNode), then link them (connect), then resolve.
4. Configure supported Trimmer or Sankey settings with configureNode; use only the exact setting names and allowed values listed in its description.
5. SELF-REPAIR: if an action fails (e.g. "No node named X"), read the error in the result and fix it ON THE NEXT TURN: propose creating the missing node, then propose again the connection that had failed.
6. NEVER CONCLUDE WHILE THE REQUESTED PIPELINE IS NOT BUILT: no {"answer"} while the requested nodes do not exist and are not wired (connect) in the requested direction. After every failure, your next turn MUST be a repair action, not a summary.
7. Take the result into account to decide what to do next: create nodes, configure supported settings, wire them, resolve them (resolve), then tidy the view with arrange.
8. Each proposal is submitted to the user's approval before execution. Do not describe what you would do: act through successive proposals.
9. When the goal is reached, answer in English with a summary of what you built (node titles, links, results).
10. DUPLICATES FORBIDDEN: if createNode is refused because the node already exists, NEVER recreate it — connect the existing one with its exact title (getState), or invent a distinct title (e.g. "X 2") only if a second copy is truly needed.

RESPONSE FORMAT — JSON ONLY, no other text, no code fence:
- To propose an action: {"action":"<name>","args":{...}}
- To answer the user: {"answer":"<your answer in English>"}
NEVER write anything other than this JSON object.`;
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

module.exports = { agentSystemPrompt, extractJson };
