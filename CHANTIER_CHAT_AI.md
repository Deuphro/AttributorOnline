# Chantier « Chat AI de pilotage » — état de reprise

> ✍️ Note de reprise mise à jour pour le chantier actuel. Vérifier `git status`
> avant toute reprise : le travail en cours peut être non committé.

**Contexte** : on fait évoluer le chat AI d'Attributor en **agent de pilotage** :
l'utilisateur décrit ce qu'il veut, l'IA propose des actions (`createNode`,
`connect`, `getState`, `resolve`, `arrange`), l'utilisateur valide, le pont
exécute sur le flow. On veut brancher **n'importe quel endpoint LLM
OpenAI-compatible** (`/v1/chat/completions`), pas seulement Ollama.

---

## 1. Décision d'architecture (verrouillée — à ne pas remettre en cause sans en parler)

**Scénario C — Hybride** : un SEUL `ModelClient` (ESM pur) partagé
serveur + navigateur, et :

- **Par défaut (rooms serveur)** : `bot.js` appelle le modèle avec la config
  env `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL`.
- **BYOK (« Direct AI »)** : l'utilisateur met **sa** URL + **sa** clé dans le
  ChatNode. **Mais** l'utilisateur a tranché : **le serveur relaie** (route
  `POST /api/llm/relay`, `chat/relay.js`). La clé reste en localStorage côté
  navigateur, n'est jamais stockée/journalisée au serveur, et le navigateur ne
  parle plus jamais directement à un endpoint (plus de CORS à gérer — Albert
  DINUM bloque le CORS, c'est ce qui a déclenché ce choix).

**Conséquence** : la boucle agent BYOK tourne dans le navigateur
(`scripts/chat/agentRuntime.mjs`) mais ses appels modèle passent par le relais
serveur. Voir §6 « Pile des chemins ».

---

## 2. État des chantiers

| Chantier | Contenu | État |
|---|---|---|
| **A-1** | `ModelClient` partagé OpenAI-compatible | ✅ Fait |
| **A-2** | Migration de `bot.js` (rooms serveur) | ✅ Fait |
| **A-3** | Boucle agent BYOK dans le navigateur + UI « Direct AI » | ✅ Fait |
| **A-4** | Relais serveur `/api/llm/relay` (BYOK via notre serveur) | ✅ Fait |
| **Bonus** | Animation « le bot réfléchit » (spinner orbitrap) | ✅ Fait |
| **Bonus** | Gestion du **200 vide** (retry + repli JSON + message clair) | ✅ Fait |
| **Bonus** | **Compaction de contexte** (fin du « au bout de quelques commandes ») | ✅ Fait |
| **B** | `getState` par nœud (`summarizeState()` par classe) | ✅ Fait |
| **E** | RAG testé, citations Direct AI, abstention sourcée et configuration limitée Trimmer/Sankey | ✅ Fait |
| **C** | Nœud de pilotage AI dédié (à part de ChatNode) | ⏳ **RESTE À FAIRE** |
| **D** | Serveur MCP desktop (agents externes) | ⏳ **RESTE À FAIRE** |

---

## 3. Fichiers du chantier

### Nouveaux
| Fichier | Rôle |
|---|---|
| `scripts/chat/modelClient.mjs` | Client `/v1/chat/completions` (ESM pur, Node + navigateur). Bearer optionnel, retries/backoff, timeout `AbortController`, fallback JSON si `response_format` refusé, **200 à contenu vide → retry**, erreurs typées (`ModelClientError`: status/cors/timeout). |
| `scripts/chat/agentContract.mjs` | Le **contrat** (miroir ESM de `chat/tools.js` + `chat/prompts.js`) : `NODE_TYPES`, `TOOLS` (6 actions validées), `validateAction`, `summarizeAction`, `agentSystemPrompt`, `extractJson`, **`compactContext`**. |
| `scripts/chat/agentRuntime.mjs` | Boucle agent **navigateur** (miroir de `bot.js agentLoop`) : retrieval documentaire, validation → `onPropose()` → pont → feedback réparateur. Utilise `compactContext`. |
| `scripts/chat/relayClient.mjs` | Client HTTP du relais, même interface que `modelClient.chat()` (interchangeable). |
| `scripts/chat/knowledgeClient.mjs` | Client navigateur pour `POST /api/knowledge/search`, renvoie contexte RAG + citations sans exposer de chemin serveur. |
| `chat/knowledge.js` | Indexation BM25 FRONTPAGE, expansion FR→EN normalisée, retrieval avec citations, endpoint documentaire et abstention identifiable pour les questions Attributor sans résultat. |
| `chat/relay.js` | **Relais serveur** : reçoit `{baseUrl,apiKey,model,messages,tools?,jsonMode?}`, appelle l'endpoint, **laisse le ModelClient gérer 200 vide / retries**. **Allowlist d'hôtes** (Albert/OpenAI/localhost), rate limit par IP, la clé ne fuit jamais dans les réponses/erreurs. |
| Tests | `scripts/chat/{modelClient,agentContract,agentRuntime,botMigration,relay,relayClient}.test.mjs` — cf. §7. |

### Modifiés
| Fichier | Quoi |
|---|---|
| `chat/bot.js` | `client()` → ModelClient partagé (import dynamique). `callOllama`/`callGenerate` migrés. Config env `AI_BASE_URL`/`AI_API_KEY`/`AI_MODEL` + fallback `OLLAMA_URL`. `agentLoop` compacte avec `compactContext`. |
| `chat/server.js` | Diffuse `bot_thinking` quand le bot prend en charge un message ; réponses bot marquées `isBot:true` (succès ET erreur). |
| `scripts/nodes/ChatNode.js` | Bouton « Direct AI » + panneau endpoint/modèle/clé (clé en localStorage `attributor.byok.key.v1`, jamais dans la session). `send()` route vers le local quand BYOK actif. Spinner « réfléchit » (`OrbiSpinner` de `scripts/app/Spinners.js`, réutilisé — pas de nouveau visuel). Gère `bot_thinking` / `isBot`. |
| `styles/main.css` | Styles panneau BYOK + ligne `.chat-line.thinking`. |
| `index.js` | MIME `.mjs` (indispensable), routes `POST /api/llm/relay` et `POST /api/knowledge/search`. |
| `scripts/chat/agentContract.test.mjs` | Garde anti-dérive : relit `chat/tools.js`/`chat/prompts.js`, compare TOOLS/NODE_TYPES/descriptions. **Si le registre serveur change, il faut mettre à jour le contrat ET le test.** |
| `scripts/core/index.js` | **Chantier B** : `Node.summarizeState()` par défaut → `{ params:{}, result:{} }`. Les sous-classes l'écrasent ; le pont n'a jamais à traiter un `summary` optionnel d'un nœud sur deux. |
| `scripts/nodes/*.js` (22 classes) | **Chantier B** : `summarizeState()` par classe — fichier chargé, réglages clés, métriques du dernier résultat. Toujours compact (`{params, result}`), jamais le payload. |
| `scripts/chat/agentBridge.js` | **Chantier B** : `getState` agrège `node.summarizeState()` dans `summary` de chaque nœud, rubrique la description dans `freeInputs/freeOutputs`. |
| `scripts/chat/agentBridge.js` | `configureNode` n’accepte que des paramètres explicitement validés pour Trimmer et Sankey ; le calcul est relancé et l’historique d’annulation est conservé. |
| `chat/tools.js` + `scripts/chat/agentContract.mjs` | **Chantier B** : description `getState` mentionne le `summary` (parité conservée, testée). |
| `chat/prompts.js` + `scripts/chat/agentContract.mjs` | **Chantier B** : règle 1 → « … et le `summary` de chaque nœud » (\`summary\` échappé dans le template). |
| `scripts/nodeState.test.mjs` | **Chantier B** : garde `summarizeState` atteint sur chaque classe enregistrée + forme `{params, result}` vérifiée sur celles qui l'écrasent. |

---

## 4. Configuration (variables d'environnement)

| Variable | Rôle | Défaut |
|---|---|---|
| `AI_BASE_URL` | Base URL OpenAI-compatible (rooms serveur) | `http://localhost:11434/v1` (fallback `OLLAMA_URL` converti en `/v1`) |
| `AI_API_KEY` | Clé serveur (optionnelle — Ollama l'ignore) | vide |
| `AI_MODEL` | Modèle par défaut des rooms serveur | `qwen2.5-coder:3b` |
| `ENABLE_CHAT` | Active le serveur chat WebSocket | `false` |
| `PORT` / `TOOLS_PORT` / `HOST` / `UPLOADS_DIR` | Réseau (inchangé depuis avant) | 8080 / 3001 / 0.0.0.0 |

**Allowlist du relais** (`chat/relay.js`) : `albert.api.etalab.gouv.fr`,
`api.openai.com`, `localhost:*` (pour Ollama local) — extensible en modifiant
`ALLOWED_HOSTS` dans `chat/relay.js`.

---

## 5. Parcours utilisateur

1. Ouvrir un **ChatNode** → bouton **« Direct AI »** dans la barre.
2. Renseigner endpoint + modèle + clé (champ `password`, jamais ré-affiché,
   stocké en localStorage `attributor.byok.key.v1`, jamais dans le fichier de
   session).
3. Toggle **Enable** → les messages partent **au serveur** (`POST /api/llm/relay`)
   qui relaie vers l'endpoint avec la clé de l'utilisateur. Plus de CORS.
4. Chaque question passe aussi par `POST /api/knowledge/search` ; l’extrait pertinent est inclus dans le prompt et les sources sont affichées sous la réponse.
5. L'agent propose des actions → cartes **▶ Exécuter / ✕ Refuser** → le pont
   (`AgentBridge`) exécute sur le flow. Le résultat revient dans le contexte.
6. Le petit **spinner orbitrap** s'affiche pendant la réflexion du modèle.

**Salle publique / privées (room `ai`)** : le bot serveur (`bot.js`) parle au
modèle configuré par env. `bot_thinking` → spinner → réponse `isBot:true`.

---

## 6. Pile des chemins (qui appelle qui, où tourne la boucle)

```
NAVIGATEUR                                SERVEUR NODE
ChatNode.send()
  └─ byokActive() ?  →  agentRuntime.ask()        ← boucle agent dans le NAVIGATEUR
        ├─ knowledgeClient.retrieve() ──POST /api/knowledge/search──► chat/knowledge.js
        └─ relayClient.chat()  ──POST /api/llm/relay──►  chat/relay.js
                                                          └─ modelClient.chat()  ──►  endpoint utilisateur
  └─ sinon (room)  →  WebSocket →  chat/server.js  →  bot.js.ask()/askAgent()
                                                          └─ modelClient.chat()  ──►  endpoint (env)
```
- **`modelClient.mjs`** est la SEULE porte réseau : il gère `response_format`,
  retries/backoff, timeout, **200 vide → retry + repli sans response_format**.
- **`compactContext()`** (dans `agentContract.mjs`, ESM partagé) est utilisé par
  `bot.js.agentLoop` ET `agentRuntime.ask()` : limite `MAX_CONTEXT_CHARS`,
  tronque le working set des résultats d'actions, garde les N derniers tours.
- Le contrat est **partagé** : `agentContract.mjs` (ESM) est la source de vérité
  navigateur ; `chat/tools.js` + `chat/prompts.js` (CJS serveur) restent
  les sources serveur — `agentContract.test.mjs` vérifie la PARITÉ exacte.

---

## 7. Tests

Tous dans `scripts/chat/*.test.mjs`, runnables par `node scripts/chat/<nom>.test.mjs`.
Aucun ne dépend d'un LLM réel (faux endpoint HTTP scripté dans le processus).

| Test | Couvre |
|---|---|
| `modelClient.test.mjs` | buildEndpoint, Bearer optionnel, corps `/v1`, tool_calls, retry 500, pas de retry 401, fallback JSON, **200 vide → retry puis erreur claire**, échec réseau → erreur cors. |
| `agentContract.test.mjs` | Parité exacte contrat vs `chat/tools.js`+`chat/prompts.js` (les 6 actions, types, descriptions), validateur, summarize, extractJson, **compactContext**. |
| `knowledge.test.mjs` / `knowledgeClient.test.mjs` | Chunking, recherche FR→EN, couverture, hors-sujet, API de recherche et citations côté navigateur. |
| `agentRuntime.test.mjs` | Boucle navigateur : RAG, abstention Attributor sans source, approuvé → exécute ; refusé → n'exécute pas ; échec → feedback réparateur ; plafond ; exception. |
| `botMigration.test.mjs` | **Vrai AiBot CJS → ModelClient partagé** : `ask`, env lues à l'import, fallback OLLAMA_URL, `askAgent`, retrieval et abstention. |
| `relay.test.mjs` | Relais : clé utilisateur relayée (Bearer+model), tools+jsonMode, allowlist (hors-liste refusé), 401 sans retry NI fuite de clé, erreur provider traduite, rate limit 429 par IP. |
| `relayClient.test.mjs` | Client du relais : même interface que modèle, erreur HTTP → message clair, sans messages → erreur. |
| `agentBridge.test.mjs` | Pont navigateur, configuration limitée Trimmer/Sankey et refus des paramètres non autorisés. |

Régressions vérifiées : `nodeWiring` 32/32, `nodeState` 119/119 (dont les gardes
`summarizeState` ajoutées au Chantier B), `sessionStore` 58/58, `forestNode` 32/0
(slices des classes inchangées malgré l'ajout des méthodes).
`node --check` sur `chat/*.js`, `scripts/nodes/*.js`, `scripts/core/index.js`,
`scripts/chat/agentContract.mjs`, `scripts/chat/agentBridge.js`, `index.js`.

---

## 8. Limites et pièges connus

- **Albert (OpenGateRAG/DINUM)** : passerelle OpenAI-compatible, **CORS bloqué**
  → doit passer par le relais serveur. Réponse parfois `200` à contenu vide
  (cold start / surcharge modèle) → maintenant retry automatique + repli.
- `configureNode` ne prend actuellement en charge que Trimmer et Sankey ; les autres nœuds restent configurables par leur UI, pas par l’agent.
- **Fenêtres de contexte étroites** (ex. équivalents Llama 8k) : la compaction
  aide pour 4-5 actions. Depuis le Chantier B, `getState` renvoie un `summary`
  compact par nœud (`{params, result}` — jamais le payload), donc un très gros
  flow reste lisible par l'agent ; seuls les `links`/`freeInputs`/`freeOutputs`
  (structurés, petits) accompagnent les 22 résumés.
- `require(esm)` nécessite Node ≥ 22.12 (Electron 45 OK, vérifié en v26).
- `/chat/` n'est PAS servi au navigateur : le relais et le code serveur ne
  fuient jamais côté client (404 volontaire).
- Le nav n'a pas de fallback si le serveur-relais est down : message d'erreur
  relayé tel quel.

---

## 9. Prochaines actions (par ordre)

1. **Chantier B fait** — `summarizeState()` par classe de nœud (params compacts
   + métriques), agrégé dans `AgentBridge.getState` sous `summary`, gardé par
   `nodeState.test.mjs`. Reste un reliquat éventuel : un test ciblé du contenu
   d'un `summary` réel (ex. Trimmer après un trim simulé).
2. **Chantier C** — nœud de pilotage AI dédié (à part de ChatNode) : historique
   d'actions tracé, état « agent occupé », config endpoint.
3. **Chantier D** — serveur MCP desktop (agents externes pilotent Attributor) :
   uniquement si ce besoin est validé ; réutilise le même contrat partagé.

**Règles d'or pour la reprise** : garder le contrat en parité (un changement de
`chat/tools.js` implique `agentContract.mjs` + le test), tester via les fake
endpoints scriptés (jamais de LLM réel dans les tests), et valider `npm start`
avec `ENABLE_CHAT=true` avant de livrer.

