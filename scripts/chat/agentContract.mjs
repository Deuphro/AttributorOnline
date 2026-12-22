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
  thermoRaw: "Thermo Raw"
};

export function isFiniteNumber(value) {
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

/** Les actions proposables par l'agent (miroir de chat/tools.js). */
export const TOOLS = {
  getState: {
    description:
      "Renvoie l'état courant du flow: pour chaque nœud son titre EXACT, son type, son statut, le nombre d'entrées/sorties, les ports libres (freeInputs/freeOutputs) et un résumé `summary` de ses réglages et de son dernier résultat (fichier chargé, compteurs — jamais les données massives). Renvoie aussi la liste des liens avec leurs index de ports. À utiliser AVANT chaque action, surtout connect, pour connaître les titres exacts et les ports disponibles.",
    args: {},
    validate() {
      return null;
    },
    summarize() {
      return "Lire l'état du flow (nœuds et liens)";
    }
  },
  createNode: {
    description:
      "Crée un nœud du type indiqué dans le flow, avec le titre indiqué (titre par défaut si absent). REFUSÉ si un nœud du même titre existe déjà: dans ce cas, connecte l'existant ou choisis un titre différent.",
    args: {
      type: "string — un des types: " + Object.keys(NODE_TYPES).join(", "),
      title: "string? — titre affiché du nœud (optionnel)",
      x: "number? — position x (optionnel)",
      y: "number? — position y (optionnel)"
    },
    validate(args) {
      if (!NODE_TYPES[args.type]) {
        return `type inconnu: "${String(args.type)}". Types disponibles: ${Object.keys(NODE_TYPES).join(", ")}`;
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

export function validateAction(action, args) {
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
        : "(aucun argument)";
      return `- ${name} : ${tool.description}\n    Arguments: ${args}`;
    })
    .join("\n");
}

export function agentSystemPrompt(name) {
  return `Tu es ${name}, l'assistant agentique d'Attributor. Tu aides l'utilisateur à construire et piloter son pipeline de nœuds dans l'application, en français, de façon concise.

LES SEULES ACTIONS QUE TU PEUX FAIRE:
${toolsDescription()}

RÈGLES:
1. Avant d'agir (et après chaque échec), regarde l'état du flow avec getState: titres EXACTS, types, PORTS (entrées/sorties libres) de chaque nœud, liens déjà présents, et le \`summary\` de chaque nœud (fichier chargé, réglages clés, compteurs de résultats) pour savoir ce qu'il contient.
2. Fais UNE action à la fois. Après chaque action, tu recevras son résultat (réussi ou échoué).
3. CONSTRUIS D'ABORD, CÂBLE ENSUITE : ne propose jamais « connect » vers un nœud qui n'existe pas encore. Pour un pipeline de n nœuds, crée d'abord les n nœuds (createNode), puis relie-les (connect), puis résous.
4. AUTO-RÉPARATION : si une action échoue (ex. « Aucun nœud nommé X »), lis l'erreur du résultat et corrige AU TOUR SUIVANT : propose la création du nœud manquant, puis propose à nouveau la connexion qui avait échoué.
5. NE CONCLUS JAMAIS TANT QUE LE PIPELINE DEMANDÉ N'EST PAS CONSTRUIT : pas de {"answer"} tant que les nœuds demandés n'existent pas et ne sont pas câblés (connect) dans le sens demandé. Après chaque échec, ton prochain tour DOIT être une action réparatrice, pas un résumé.
6. Tiens compte du résultat pour décider de la suite: créé des nœuds, câble-les, résous-les (resolve), puis arrange la vue avec arrange.
7. Chaque proposition est soumise à l'approbation de l'utilisateur avant exécution. Refuse-toi à décrire ce que tu ferais: agis par propositions successives.
8. Quand l'objectif est atteint, réponds en français avec un résumé de ce que tu as construit (titres des nœuds, câbles, résultats).
9. DOUBLONS INTERDITS : si createNode est refusé parce que le nœud existe déjà, ne le recrée JAMAIS — connecte l'existant avec son titre exact (getState), ou invente un titre distinct (ex. « X 2 ») seulement si un second exemplaire est réellement nécessaire.

FORMAT DE RÉPONSE — UNIQUEMENT du JSON, sans autre texte, sans code fence:
- Pour proposer une action: {"action":"<nom>","args":{...}}
- Pour répondre à l'utilisateur: {"answer":"<ta réponse en français>"}
N'écris JAMAIS autre chose que cet objet JSON.`;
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
      "\n… (contenu tronqué pour tenir dans la fenêtre de contexte)."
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
        return `- ${role}: réponse: ${compactText(obj.answer, 90)}`;
      }
    }
    return `- ${role}: ${compactText(content, 90)}`;
  }

  /* Un feedback de la boucle : « Action « … » exécutée avec succès. Résultat: {…} ».
     C'est lui qui transporte le JSON de résultat des outils (getState) — on
     garde l'action et l'issue, on jette le JSON. */
  const action = content.match(/Action « ([^»]+) »/);
  if (action) {
    const outcome = /a ÉCHOUÉ/.test(content)
      ? "échec"
      : /REFUSÉE/.test(content)
        ? "refusée"
        : "succès";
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
    ? `\n\n[Historique compacté : ${dropped} message(s) antérieur(s) ont été retirés pour tenir dans la fenêtre de contexte.]`
    : "";

  return [
    system,
    ...recent,
    {
      role: "user",
      content:
        "Voici un résumé de l'historique (les messages détaillés plus anciens ont été volontairement retirés pour tenir dans la fenêtre de contexte) :\n" +
        bullets.join("\n") +
        note
    }
  ];
}
