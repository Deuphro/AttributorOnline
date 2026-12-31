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

function isFiniteNumber(value) {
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

function validateAction(action, args) {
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

function summarizeAction(action, args) {
  const tool = TOOLS[action];
  if (!tool || typeof tool.summarize !== "function") {
    return `${action} ${JSON.stringify(args)}`;
  }
  return tool.summarize(args);
}

module.exports = { TOOLS, NODE_TYPES, validateAction, summarizeAction };
