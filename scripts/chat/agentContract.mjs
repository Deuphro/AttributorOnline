/* scripts/chat/agentContract.mjs — LE contrat agent, version ESM partagée.

   Ce module est la copie navigable du registre serveur chat/tools.js (les 5
   actions validées) et des instructions chat/prompts.js. Il existe pour une
   seule raison : le mode BYOK tourne ENTIÈREMENT dans le navigateur, et le
   navigateur ne peut pas importer chat/ (CJS, et non servi).

   La règle du repo est qu'un contrat ne doit pas dériver (cf.
   nodeWiring.test.mjs). Ici elle est tenue mécaniquement par
   scripts/chat/agentContract.test.mjs, qui relit chat/tools.js et compare les
   clés de TOOLS, NODE_TYPES, descriptions et validateurs. Si le registre
   serveur gagne une action, ce fichier DOIT la gagner aussi — sinon le test
   rouge le crie. */

/** Les types de nœuds que les menus peuvent réellement créer (miroir de
    chat/tools.js). */
export const NODE_TYPES = {
  delimitedText: "Delimited Text",
  trimmer: "Trimmer",
  fkmd: "F-KMD",
  peakPicking: "Peak Picking",
  simpleXYPlot: "Simple XY Plot",
  houghTransform: "Hough Transform",
  calibration: "Calibration",
  formulaCollection: "Formula Collections",
  attribution: "Attribution",
  isotopicMask: "Isotopic Mask",
  sankey: "Sankey",
  matchingCenter: "Matching Center",
  stoichiometricAnalysis: "Stoichiometric Analysis",
  chat: "Chat",
  massCalculator: "Mass Calculator",
  mzmlImport: "MZML Import",
  mzmlExport: "MZML Export",
  dataCollectionImport: "Data Collections",
  brukerBaf: "Bruker BAF",
  thermoRaw: "Thermo Raw",
  chromato: "Chromatogram",
  chromatoPresenter: "Chromatogram Presenter"
};

const CONFIGURABLE_SETTINGS = {
  method: { type: "enum", values: ["passthrough", "madResidual", "intensityThreshold"] },
  lowBound: { type: "numberOrNull" },
  highBound: { type: "numberOrNull" },
  logY: { type: "boolean" },
  sortMode: { type: "enum", values: ["mass", "intensity", "name"] },
  sortOrder: { type: "enum", values: ["asc", "desc"] },
  groupMode: { type: "enum", values: ["elements", "formula"] },
  linkValue: { type: "enum", values: ["mass", "count", "intensity"] }
};

export function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function validSettingValue(name, value) {
  const setting = CONFIGURABLE_SETTINGS[name];
  if (!setting) return false;
  if (setting.type === "enum") return setting.values.includes(value);
  if (setting.type === "boolean") return typeof value === "boolean";
  if (setting.type === "numberOrNull") return value === null || isFiniteNumber(value);
  return false;
}

function checkString(value, { min = 0, max = 200 } = {}) {
  if (typeof value !== "string") {
    return `"${String(value)}" must be a string`;
  }
  if (value.length < min || value.length > max) {
    return `must be within [${min},${max}] characters`;
  }
  return null;
}

function checkOptionalInt(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value > 64) {
    return `"${String(value)}" must be an integer in [0,64]`;
  }
  return null;
}

/** Les actions proposables par l'agent (miroir de chat/tools.js). */
export const TOOLS = {
  getState: {
    description:
      "Returns the current flow state: for each node its EXACT title, type, status, number of inputs/outputs, the free ports (freeInputs/freeOutputs) and a `summary` of its settings and latest result (loaded file, counters — never the bulk data). Also returns the list of links with their port indexes. Use BEFORE every action, especially connect, to learn the exact titles and the available ports.",
    args: {},
    validate() {
      return null;
    },
    summarize() {
      return "Read the flow state (nodes and links)";
    }
  },
  createNode: {
    description:
      "Creates a node of the given type in the flow, with the given title (default title when absent). REFUSED if a node with the same title already exists: in that case, connect the existing one or choose a different title.",
    args: {
      type: "string — one of the types: " + Object.keys(NODE_TYPES).join(", "),
      title: "string? — displayed node title (optional)",
      x: "number? — x position (optional)",
      y: "number? — y position (optional)"
    },
    validate(args) {
      if (!NODE_TYPES[args.type]) {
        return `unknown type: "${String(args.type)}". Available types: ${Object.keys(NODE_TYPES).join(", ")}`;
      }
      return (
        (args.title !== undefined && checkString(args.title, { min: 0, max: 120 })) ||
        (args.x !== undefined && !isFiniteNumber(args.x) ? "x must be a number" : null) ||
        (args.y !== undefined && !isFiniteNumber(args.y) ? "y must be a number" : null) ||
        null
      );
    },
    summarize(args) {
      return `Create a node "${NODE_TYPES[args.type]}"${args.title ? ` titled "${args.title}"` : ""}`;
    }
  },
  configureNode: {
    description:
      "Changes explicitly supported settings on an existing node. For Trimmer: method (passthrough, madResidual, intensityThreshold), lowBound, highBound, logY. For Sankey: sortMode (mass, intensity, name), sortOrder (asc, desc), groupMode (elements, formula), linkValue (mass, count, intensity). Only the listed settings are accepted; values are validated and the node is recomputed.",
    args: {
      node: "string — exact title of the Trimmer or Sankey node",
      settings: "object — one or more explicitly supported setting names and values"
    },
    validate(args) {
      if (checkString(args.node, { min: 1, max: 120 })) return "node must be a non-empty title";
      if (!args.settings || typeof args.settings !== "object" || Array.isArray(args.settings)) {
        return "settings must be an object";
      }
      const entries = Object.entries(args.settings);
      if (!entries.length || entries.length > 8) return "settings must contain between 1 and 8 entries";
      for (const [name, value] of entries) {
        if (!validSettingValue(name, value)) return `unsupported setting or invalid value: "${name}"`;
      }
      return null;
    },
    summarize(args) {
      return `Configure "${args.node}" (${Object.keys(args.settings).join(", ")})`;
    }
  },
  connect: {
    description:
      "Links two existing nodes: from the `out` output of node `from` to the `in` input of node `to` (defaults: out=0, in=0). Use the EXACT titles returned by getState, and check that the `out`/`in` ports exist. An identical cable that is already present is refused.",
    args: {
      from: "string — exact title of the source node",
      to: "string — exact title of the target node",
      out: "number? — output index (default 0)",
      in: "number? — input index (default 0)"
    },
    validate(args) {
      return (
        checkString(args.from, { min: 1 }) ||
        checkString(args.to, { min: 1 }) ||
        checkOptionalInt(args.out) ||
        checkOptionalInt(args.in) ||
        null
      );
    },
    summarize(args) {
      return `Wire "${args.from}" → "${args.to}" (output ${args.out ?? 0}, input ${args.in ?? 0})`;
    }
  },
  resolve: {
    description:
      "Runs the computation of a node by its exact title. Waits for resolution to finish, then propagates to downstream nodes.",
    args: { node: "string — exact title of the node to resolve" },
    validate(args) {
      return checkString(args.node, { min: 1 }) || null;
    },
    summarize(args) {
      return `Resolve node "${args.node}"`;
    }
  },
  arrange: {
    description: "Rearranges the flow nodes and fits the view to show everything.",
    args: {},
    validate() {
      return null;
    },
    summarize() {
      return "Rearrange and fit the flow view";
    }
  }
};

export function validateAction(action, args) {
  const tool = TOOLS[action];
  if (!tool) {
    return { ok: false, error: `unknown action: "${String(action)}"` };
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return { ok: false, error: "args must be an object" };
  }
  const unexpected = Object.keys(args).find((key) => !Object.prototype.hasOwnProperty.call(tool.args, key));
  if (unexpected) {
    return { ok: false, error: `unexpected argument "${unexpected}" for action "${action}"` };
  }
  const error = tool.validate(args);
  if (error) {
    return { ok: false, error: `action "${action}": ${error}` };
  }
  return { ok: true, args: { ...args } };
}

export function summarizeAction(action, args) {
  const tool = TOOLS[action];
  if (!tool || typeof tool.summarize !== "function") {
    return `${action} ${JSON.stringify(args)}`;
  }
  return tool.summarize(args);
}


/* ---- instructions du modèle (miroir de chat/prompts.js) ----------------- */

export function toolsDescription() {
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

export function agentSystemPrompt(name) {
  return `You are ${name}, the agentic assistant of Attributor. You help the user build and drive their node pipeline in the application, in English, concisely.

THE ONLY ACTIONS YOU CAN DO:
${toolsDescription()}

RULES:
1. Before acting (and after every failure), look at the flow state with getState: EXACT titles, types, PORTS (free inputs/outputs) of each node, existing links, and each node's \`summary\` (loaded file, key settings, result counters) to know what it contains.
2. Do ONE action at a time. After each action, you will receive its result (succeeded or failed).
3. BUILD FIRST, WIRE NEXT: never propose "connect" to a node that does not exist yet. For an n-node pipeline, first create the n nodes (createNode), then link them (connect), then resolve.
4. SELF-REPAIR: if an action fails (e.g. "No node named X"), read the error in the result and fix it ON THE NEXT TURN: propose creating the missing node, then propose again the connection that had failed.
5. NEVER CONCLUDE WHILE THE REQUESTED PIPELINE IS NOT BUILT: no {"answer"} while the requested nodes do not exist and are not wired (connect) in the requested direction. After every failure, your next turn MUST be a repair action, not a summary.
6. Take the result into account to decide what to do next: create nodes, configure supported Trimmer or Sankey settings with configureNode, wire them, resolve them (resolve), then tidy the view with arrange.
7. Each proposal is submitted to the user's approval before execution. Do not describe what you would do: act through successive proposals.
8. When the goal is reached, answer in English with a summary of what you built (node titles, links, results).
9. DUPLICATES FORBIDDEN: if createNode is refused because the node already exists, NEVER recreate it — connect the existing node with its exact title (getState), or invent a distinct title (e.g. "X 2") only if a second copy is truly needed.

RESPONSE FORMAT — JSON ONLY, no other text, no code fence:
- To propose an action: {"action":"<name>","args":{...}}
- To answer the user: {"answer":"<your answer in English>"}
NEVER write anything other than this JSON object.`;
}

/* Extract the JSON object from a possibly noisy model answer: strips code
   fences and pulls the first balanced {...} block. Returns null when no
   object can be found. */
export function extractJson(text) {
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

/* Compacte l'historique de la boucle agent quand il déborde. UNE SEULE
   implémentation, partagée par les deux boucles (serveur bot.js et BYOK).

   Le problème : chaque getState renvoie tout le flow (nœuds + ports + liens) et
   ce JSON massif est recopié dans le feedback « Résultat: … » à chaque tour
   tool. Sur un modèle à contexte étroit (Albert/OpenGateRAG, type 8k),
   l'historique finit par saturer la fenêtre et le modèle renvoie un 200 vide.

   La compaction est le remède — basée sur la TAILLE, pas sur le préfixe :
   - les k derniers messages (défaut 4) gardent leur contenu réel : le modèle
     voit encore les dernières actions, résultats et décisions ;
   - les messages plus anciens sont remplacés par des TIRETS courts
     (une action + son issue, une réponse tronquée) ; le budget de caractères
     autorisé pour ces tirets est plafonné (défaut 12000), l'excédent est
     purement retiré ;
   - chaque message « gardé » est lui-même tronqué s'il dépasse
     maxContentLength, pour qu'un getState géant à lui seul ne suffise pas à
     faire déborder ;
   - le system prompt (messages[0]) n'est jamais touché.

   ```js
   compactContext(messages, { keepRecent: 4, maxOlderChars: 12000, maxContentLength: 10000 })
   ```
*/
function clipContent(message, max) {
  if (!message || typeof message.content !== "string" || message.content.length <= max) return message;
  return {
    ...message,
    content:
      message.content.slice(0, max) +
      "\n… (content truncated to fit the context window)."
  };
}

function summarizeMessage(message) {
  const content = String(message?.content ?? "");
  const role = message?.role ?? "user";
  const compactText = (s, n) => s.replace(/\s+/g, " ").trim().slice(0, n);
  const trimmed = content.trim();

  /* Un message du modèle en JSON (action ou réponse), ou un feedback qui
     commence par un objet : on extrait le sens, pas le volume. */
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const obj = extractJson(content);
    if (obj && typeof obj === "object") {
      if (typeof obj.action === "string") {
        const args = obj.args ? ` args=${JSON.stringify(obj.args).slice(0, 100)}` : "";
        return `- ${role}: action=${obj.action}${args}`;
      }
      if (typeof obj.answer === "string") {
        return `- ${role}: answer: ${compactText(obj.answer, 90)}`;
      }
    }
    return `- ${role}: ${compactText(content, 90)}`;
  }

  /* A loop feedback message: `Action "…" executed successfully. Result: {…}`.
     It carries the tool result JSON (getState) — we keep the action and the
     outcome, and drop the JSON. */
  const action = content.match(/Action "([^"]+)"/);
  if (action) {
    const outcome = /FAILED/.test(content)
      ? "failed"
      : /REJECTED/.test(content)
        ? "rejected"
        : "success";
    return `- ${role}: ${compactText(action[1], 60)} → ${outcome}`;
  }

  return `- ${role}: ${compactText(content, 90)}`;
}

export function compactContext(messages, { keepRecent = 4, maxOlderChars = 12000, maxContentLength = 10000 } = {}) {
  if (!Array.isArray(messages) || messages.length === 0) return messages ?? [];
  if (messages.length === 1) return messages;

  const system = messages[0];
  const rest = messages.slice(1);
  if (rest.length <= keepRecent) {
    /* Au-dessous du seuil on ne touche RIEN (seule protection des très gros
       messages récents) SAUF la troncature de sécurité. */
    const clipped = rest.map((m) => clipContent(m, maxContentLength));
    return [system, ...clipped];
  }

  const recent = rest.slice(-keepRecent).map((m) => clipContent(m, maxContentLength));
  const older = rest.slice(0, -keepRecent);

  /* On résume les plus récents d'abord, jusqu'à épuisement du budget. */
  const bullets = [];
  let used = 0;
  for (let i = older.length - 1; i >= 0; i--) {
    const bullet = summarizeMessage(older[i]);
    const cost = bullet.length;
    if (used + cost > maxOlderChars) break; /* l'excédent est retiré, pas résumé */
    bullets.unshift(bullet);
    used += cost;
  }
  const dropped = older.length - bullets.length;
  const note = dropped
    ? `\n\n[Compacted history: ${dropped} earlier message(s) were removed to fit the context window.]`
    : "";

  return [
    system,
    ...recent,
    {
      role: "user",
      content:
        "Here is a history summary (older detailed messages were intentionally removed to fit the context window):\n" +
        bullets.join("\n") +
        note
    }
  ];
}
