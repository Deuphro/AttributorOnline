/* scripts/chat/agentBridge.js — BRIQUE 1 : le pont d'exécution côté navigateur.

   Exposé sur `globalThis.AgentBridge`, il implémente exactement les actions du
   registre `chat/tools.js` (le contrat). Rien ici n'est un `eval` libre : chaque
   action valide puis appelle les VRAIES méthodes du Flow et des nœuds — le même
   chemin que les menus et les scripts de démonstration.

   Le serveur ne fait jamais exécuter ce pont directement : il propose une
   action au ChatNode, l'utilisateur l'approuve, et c'est alors seulement que
   le navigateur appelle la méthode correspondante ici. */

const TOOL_TITLES = {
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

const CONFIGURABLE_BY_NODE = {
  TrimmerNode: new Set(["method", "lowBound", "highBound", "logY"]),
  SankeyNode: new Set(["sortMode", "sortOrder", "groupMode", "linkValue"])
};

function validNodeSetting(nodeType, name, value) {
  if (!CONFIGURABLE_BY_NODE[nodeType]?.has(name)) return false;
  if (name === "method") return ["passthrough", "madResidual", "intensityThreshold"].includes(value);
  if (name === "lowBound" || name === "highBound") return value === null || (typeof value === "number" && Number.isFinite(value));
  if (name === "logY") return typeof value === "boolean";
  if (name === "sortMode") return ["mass", "intensity", "name"].includes(value);
  if (name === "sortOrder") return ["asc", "desc"].includes(value);
  if (name === "groupMode") return ["elements", "formula"].includes(value);
  if (name === "linkValue") return ["mass", "count", "intensity"].includes(value);
  return false;
}

async function requireFlow() {
  const app = globalThis.Attributor;
  if (!app || !app.channel) {
    throw new Error("Attributor is not ready");
  }
  const flow = app.channel.get("mainFlow");
  if (!flow) {
    throw new Error("mainFlow not found");
  }
  return flow;
}

/* Titles are the agent's only handle on a node, but small models drift on case
   and accents ("peak picking" vs "Peak Picking"). Compare NORMALISED titles so
   the handle still resolves. And since the app does not make titles unique, a
   truly ambiguous name is refused instead of silently wiring the first node
   that comes along. */
function normalizeTitle(text) {
  return String(text ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function findNode(flow, title) {
  const wanted = normalizeTitle(title);
  if (!wanted) {
    throw new Error("Cannot find a node with an empty title.");
  }
  const matches = [...flow.nodeSet].filter(
    (node) => normalizeTitle(node.title) === wanted
  );
  if (matches.length === 0) {
    throw new Error(`No node named "${String(title ?? "").trim()}" in the flow`);
  }
  if (matches.length > 1) {
    throw new Error(
      `${matches.length} nodes match "${String(title ?? "").trim()}" — duplicate title, I cannot choose for you. ` +
      `Reload the state with getState, then rename the duplicates in the app to unique titles before proposing a connection.`
    );
  }
  return matches[0];
}

const AgentBridge = {
  async getState() {
    const flow = await requireFlow();
    /* Occupancy per port is advisory (an input can host several cables from
       different sources), but it tells the model which indexes exist at all
       and which one is already cabled — the two things that make a connect
       fail in canLink(). */
    const usedIn = new Map();
    const usedOut = new Map();
    for (const link of flow.linkList) {
      if (!link.inputNode || !link.outputNode) continue;
      const outIdx = Number(link.inputAnchor?.id ?? 0);
      const inIdx = Number(link.outputAnchor?.id ?? 0);
      if (!usedOut.has(link.inputNode)) usedOut.set(link.inputNode, new Set());
      usedOut.get(link.inputNode).add(outIdx);
      if (!usedIn.has(link.outputNode)) usedIn.set(link.outputNode, new Set());
      usedIn.get(link.outputNode).add(inIdx);
    }
    const nodes = [];
    for (const node of flow.nodeSet) {
      const inputs = [];
      for (let i = 0; i < (node.inputs?.length ?? 0); i++) inputs.push(i);
      const outputs = [];
      for (let j = 0; j < (node.outputs?.length ?? 0); j++) outputs.push(j);
      nodes.push({
        title: node.title,
        type: node.constructor?.name ?? null,
        status: node.status ?? null,
        inputs: inputs.length,
        outputs: outputs.length,
        freeInputs: inputs.filter((i) => !(usedIn.get(node)?.has(i))),
        freeOutputs: outputs.filter((j) => !(usedOut.get(node)?.has(j))),
        position: node.parameters?.position
          ? { x: node.parameters.position.x, y: node.parameters.position.y }
          : null,
        /* Chantier B: wherever the node knows how to summarise what it holds
           (file, settings, result counts), that summary rides with the state —
           always compact, never the data itself. */
        summary: typeof node.summarizeState === "function"
          ? node.summarizeState()
          : null
      });
    }
    const links = [];
    for (const link of flow.linkList) {
      /* Dans linkList, inputNode = le nœud qui FOURNIT la donnée (sortie),
         outputNode = le nœud qui la REÇOIT (entrée). */
      links.push({
        from: link.inputNode?.title ?? null,
        fromIndex: Number(link.inputAnchor?.id ?? 0),
        to: link.outputNode?.title ?? null,
        toIndex: Number(link.outputAnchor?.id ?? 0)
      });
    }
    return { ok: true, result: { nodes, links } };
  },

  async configureNode({ node: title, settings } = {}) {
    const flow = await requireFlow();
    let target;
    try {
      target = findNode(flow, title);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    const nodeType = target.constructor?.name;
    const updates = settings && typeof settings === "object" && !Array.isArray(settings)
      ? Object.entries(settings)
      : [];
    if (!updates.length) {
      return { ok: false, error: "settings must contain at least one supported setting." };
    }
    for (const [name, value] of updates) {
      if (!validNodeSetting(nodeType, name, value)) {
        return {
          ok: false,
          error: `"${name}" is not a supported setting for ${nodeType || "this node"}. Supported nodes: Trimmer and Sankey.`
        };
      }
    }

    if (nodeType === "TrimmerNode") {
      const before = target.trimSettingsSnapshot();
      const after = { ...before, ...settings, methodParams: { ...before.methodParams } };
      if (
        Number.isFinite(after.lowBound) &&
        Number.isFinite(after.highBound) &&
        after.lowBound > after.highBound
      ) {
        return { ok: false, error: "lowBound cannot be greater than highBound." };
      }
      await target.restoreTrimSettings(after);
      target.recordTrimSettings(before, `Configure ${target.title}`);
      return {
        ok: true,
        result: { title: target.title, settings: Object.fromEntries(updates) }
      };
    }

    const before = Object.fromEntries(updates.map(([name]) => [name, target.parameters[name]]));
    const apply = async (values) => {
      Object.assign(target.parameters, values);
      target.renderAccordion();
      await target.resolveAndPropagate();
    };
    await apply(settings);
    const after = Object.fromEntries(updates.map(([name, value]) => [name, value]));
    flow.origin?.history?.record?.({
      label: `Configure ${target.title}`,
      undo: () => apply(before),
      redo: () => apply(after)
    });
    return {
      ok: true,
      result: { title: target.title, settings: after }
    };
  },

  /* Crée un nœud par le vrai CustomEvent des menus (`createNode`),
     puis applique la position demandée une fois le nœud en place. */
  async createNode({ type, title, x, y } = {}) {
    const flow = await requireFlow();
    if (!TOOL_TITLES[type]) {
      return { ok: false, error: `unknown type: "${String(type)}"` };
    }
    /* Default title: the menu name. A node created with an empty title would
       be impossible to reach afterwards through findNode(title). */
    const shown =
      (typeof title === "string" && title.trim()) || TOOL_TITLES[type];
    /* The app does not make titles unique, and findNode() refuses ambiguity:
       a second node under the very same title could never be reached by a
       connect. Refuse the duplicate instead of silently growing the graph. */
    const duplicate = [...flow.nodeSet].some(
      (node) => normalizeTitle(node.title) === normalizeTitle(shown)
    );
    if (duplicate) {
      return {
        ok: false,
        error: `A node named "${shown}" already exists in the flow — do not create it again. ` +
          `Propose connect with that title, or use a distinct title (e.g. "${shown} 2") if a second copy is truly necessary.`
      };
    }
    const before = new Set(flow.nodeSet);
    const custom = new CustomEvent("createNode", {
      detail: { msg: { title: shown, type } }
    });
    /* Channel.js attache les handlers de menu sur globalThis (window), pas sur
       document. Un événement dispatché sur document n'atteint jamais window
       quand il ne bubble pas — la création de nœud silencieusement ignorée.
       On dispatche donc globalement, comme le font les scripts de démo. */
    globalThis.dispatchEvent(custom);
    await new Promise((resolve) => setTimeout(resolve, 50));
    let created = null;
    for (const node of flow.nodeSet) {
      if (!before.has(node)) {
        created = node;
        break;
      }
    }
    if (!created) {
      return { ok: false, error: `node "${TOOL_TITLES[type]}" was not created` };
    }
    if (Number.isFinite(x) && Number.isFinite(y)) {
      try {
        created.applyPosition({ x, y });
      } catch {
        /* non bloquant : l'auto-layout a déjà placé le nœud */
      }
    }
    try {
      flow.revealNode(created);
    } catch {
      /* facétieux : le nœud existe, le cadrage est un confort */
    }
    return {
      ok: true,
      result: {
        title: created.title,
        type: created.constructor?.name ?? null,
        status: created.status ?? null
      }
    };
  },

  /* `from` fournit la donnée (sortie), `to` la reçoit (entrée). */
  async connect({ from, to, out = 0, in: input = 0 } = {}) {
    const flow = await requireFlow();
    let source;
    let target;
    try {
      source = findNode(flow, from);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    try {
      target = findNode(flow, to);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    const sourceIndex = Number(out ?? 0);
    const targetIndex = Number(input ?? 0);

    /* canLink() stays the final word: the diagnostics below only exist to
       tell the model WHY it was refused, so its next proposal is different
       instead of a blind repeat. */
    if (!flow.canLink({ source, sourceIndex, target, targetIndex })) {
      if (source === target) {
        return { ok: false, error: `Cannot connect "${source.title}" to itself.` };
      }
      if (!Number.isInteger(sourceIndex) || sourceIndex < 0 || sourceIndex >= source.outputs.length) {
        return {
          ok: false,
          error: `"${source.title}" has no output at index ${sourceIndex}. ` +
            `Its outputs: ${Array.from({ length: source.outputs.length }, (_, i) => i).join(", ") || "none"}. Propose a valid connect.`
        };
      }
      if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= target.inputs.length) {
        return {
          ok: false,
          error: `"${target.title}" has no input at index ${targetIndex}. ` +
            `Its inputs: ${Array.from({ length: target.inputs.length }, (_, i) => i).join(", ") || "none"}. Propose a valid connect.`
        };
      }
      const alreadyThere = flow.linkList.some((link) =>
        link.inputNode === source &&
        link.outputNode === target &&
        Number(link.inputAnchor?.id) === sourceIndex &&
        Number(link.outputAnchor?.id) === targetIndex
      );
      if (alreadyThere) {
        return {
          ok: false,
          error: `The link "${source.title}" → "${target.title}" (output ${sourceIndex}, input ${targetIndex}) already exists. Move on to the next link or finish.`
        };
      }
      if (flow.reaches(target, source)) {
        return {
          ok: false,
          error: `Impossible: "${source.title}" is already downstream of "${target.title}". This link would create a loop. Wire in the pipeline direction.`
        };
      }
      return {
        ok: false,
        error: `Link "${source.title}" → "${target.title}" refused without a known reason: reload the state with getState.`
      };
    }
    const link = flow.linkNodes({ source, sourceIndex, target, targetIndex, record: false, relayout: true });
    if (!link) {
      return { ok: false, error: `Link "${source.title}" → "${target.title}" refused: reload the state with getState.` };
    }
    const details = `${sourceIndex ? `, output ${sourceIndex}` : ""}${targetIndex ? `, input ${targetIndex}` : ""}`;
    return { ok: true, result: `"${source.title}" → "${target.title}"${details}` };
  },

  /* Résout le nœud demandé puis propage à tout l'aval (le chemin officiel
     est resolveFlow, qui part des feuilles). Les nœuds lourds (Peak picking,
     F-KMD…) prennent un peu de temps en WASM; on laisse la résolution
     s'établir avant de rapporter le statut. */
  async resolve({ node } = {}) {
    const flow = await requireFlow();
    const target = findNode(flow, node);
    await flow.resolveFlow({ force: false });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return {
      ok: true,
      result: {
        title: target.title,
        status: target.status ?? null,
        resolved: target.status === "resolved"
      }
    };
  },

  /* Réorganise les nœuds (arrangeNodes enregistre l'historique) et cadre la
     vue sur tout le contenu. */
  async arrange() {
    const flow = await requireFlow();
    try {
      flow.arrangeNodes();
    } catch {
      /* si l'historique refuse, on fait l'auto-layout simple */
      flow.autoLayout();
    }
    try {
      flow.fitField();
    } catch {
      /* fitField est optionnel selon l'état du champ */
    }
    return { ok: true, result: "view rearranged and fitted" };
  }
};

export function installAgentBridge() {
  globalThis.AgentBridge = AgentBridge;
  return AgentBridge;
}

/* Self-install pour les pages qui importent ce module en last resort. */
if (typeof window !== "undefined" && !globalThis.AgentBridge) {
  installAgentBridge();
}
