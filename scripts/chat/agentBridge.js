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
  thermoRaw: "Thermo Raw"
};

async function requireFlow() {
  const app = globalThis.Attributor;
  if (!app || !app.channel) {
    throw new Error("Attributor n'est pas prêt");
  }
  const flow = app.channel.get("mainFlow");
  if (!flow) {
    throw new Error("mainFlow introuvable");
  }
  return flow;
}

function findNode(flow, title) {
  const title_ = String(title ?? "").trim();
  for (const node of flow.nodeSet) {
    if (node.title === title_) return node;
  }
  throw new Error(`Aucun nœud nommé « ${title_} » dans le flow`);
}

const AgentBridge = {
  async getState() {
    const flow = await requireFlow();
    const nodes = [];
    for (const node of flow.nodeSet) {
      nodes.push({
        title: node.title,
        type: node.constructor?.name ?? null,
        status: node.status ?? null,
        position: node.parameters?.position
          ? { x: node.parameters.position.x, y: node.parameters.position.y }
          : null
      });
    }
    const links = [];
    for (const link of flow.linkList) {
      /* Dans linkList, inputNode = le nœud qui FOURNIT la donnée (sortie),
         outputNode = le nœud qui la REÇOIT (entrée). */
      links.push({
        from: link.inputNode?.title ?? null,
        to: link.outputNode?.title ?? null
      });
    }
    return { ok: true, result: { nodes, links } };
  },

  /* Crée un nœud par le vrai CustomEvent des menus (`createNode`),
     puis applique la position demandée une fois le nœud en place. */
  async createNode({ type, title, x, y } = {}) {
    const flow = await requireFlow();
    if (!TOOL_TITLES[type]) {
      return { ok: false, error: `type inconnu: "${String(type)}"` };
    }
    /* Default title: the menu name. A node created with an empty title would
       be impossible to reach afterwards through findNode(title). */
    const shown =
      (typeof title === "string" && title.trim()) || TOOL_TITLES[type];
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
      return { ok: false, error: `le nœud "${TOOL_TITLES[type]}" n'a pas été créé` };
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
    const source = findNode(flow, from);
    const target = findNode(flow, to);
    const link = flow.linkNodes({
      source,
      sourceIndex: Number(out),
      target,
      targetIndex: Number(input),
      record: false,
      relayout: true
    });
    if (!link) {
      return {
        ok: false,
        error: "câble refusé (canal invalide, cycle, ou câble déjà présent)"
      };
    }
    return { ok: true, result: `« ${from} » → « ${to} »` };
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
    return { ok: true, result: "vue réorganisée et cadrée" };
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
