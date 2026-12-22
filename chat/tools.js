/* chat/tools.js — the actions the AI agent may propose.

   The contract between the model, the server and the browser bridge
   (scripts/chat/agentBridge.js). Every action name declared here MUST be
   implemented in the bridge, and every argument is validated HERE before the
   proposal is sent to the user for approval. Nothing the model replies is ever
   run blindly on the flow.

   The model does not see this file: the description below is what the prompt
   (chat/prompts.js) hands it. */

/* The node types the menus can actually create (MainFlowMenu.createNode),
   with the title a user would see in the menus. */
const NODE_TYPES = {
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
  thermoRaw: "Thermo Raw"
};

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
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

const TOOLS = {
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
        checkString(args.title, { min: 0, max: 120 }) ||
        (args.x !== undefined && !isFiniteNumber(args.x) ? "x must be a number" : null) ||
        (args.y !== undefined && !isFiniteNumber(args.y) ? "y must be a number" : null) ||
        null
      );
    },
    summarize(args) {
      return `Créer un nœud « ${NODE_TYPES[args.type]} »${args.title ? ` intitulé « ${args.title} »` : ""}`;
    }
  },
  connect: {
    description:
      "Relie deux nœuds existants: de la sortie `out` du nœud `from` vers l'entrée `in` du nœud `to` (défauts: out=0, in=0). Utilise les TITRES exacts renvoyés par getState, et vérifie que les ports `out`/`in` existent. Un câble identique déjà présent est refusé.",
    args: {
      from: "string — titre exact du nœud source",
      to: "string — titre exact du nœud cible",
      out: "number? — index de sortie (défaut 0)",
      in: "number? — index d'entrée (défaut 0)"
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
      return `Câbler « ${args.from} » → « ${args.to} » (sortie ${args.out ?? 0}, entrée ${args.in ?? 0})`;
    }
  },
  resolve: {
    description:
      "Lance le calcul d'un nœud par son titre exact. Attend la fin de la résolution puis propage aux nœuds aval.",
    args: { node: "string — titre exact du nœud à résoudre" },
    validate(args) {
      return checkString(args.node, { min: 1 }) || null;
    },
    summarize(args) {
      return `Résoudre le nœud « ${args.node} »`;
    }
  },
  arrange: {
    description: "Réorganise les nœuds du flow et cadre la vue pour tout montrer.",
    args: {},
    validate() {
      return null;
    },
    summarize() {
      return "Réorganiser et cadrer la vue du flow";
    }
  }
};

function validateAction(action, args) {
  const tool = TOOLS[action];
  if (!tool) {
    return { ok: false, error: `action inconnue: "${String(action)}"` };
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return { ok: false, error: "args must be an object" };
  }
  const error = tool.validate(args);
  if (error) {
    return { ok: false, error: `action "${action}": ${error}` };
  }
  return { ok: true, args: { ...args } };
}

function summarizeAction(action, args) {
  const tool = TOOLS[action];
  if (!tool || typeof tool.summarize !== "function") {
    return `${action} ${JSON.stringify(args)}`;
  }
  return tool.summarize(args);
}

module.exports = { TOOLS, NODE_TYPES, validateAction, summarizeAction };
