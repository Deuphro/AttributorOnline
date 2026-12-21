/* scripts/chat/agentRuntime.mjs — la boucle agent côté navigateur (mode BYOK).

   Le miroir navigateur de la boucle de chat/bot.js (agentLoop) : le modèle est
   interrogé tour à tour, chaque action est validée par le contrat partagé,
   proposée à l'utilisateur (onPropose), exécutée — seulement s'il approuve —
   via globalThis.AgentBridge, et le résultat est renvoyé au modèle.

   La différence avec le serveur : rien ici ne passe par un WebSocket ni par le
   process Node. La clé de l'utilisateur ne quitte jamais sa machine : le
   ModelClient est appelé depuis la page, et seule la réponse du modèle rentre
   dans le log du chat. */

import { agentSystemPrompt, extractJson, validateAction, summarizeAction, compactContext } from "./agentContract.mjs";

const MAX_HISTORY_MESSAGES = 40;
const MAX_AGENT_LOOP_MESSAGES = 30;

export function createAgentRuntime({ client, bridge, name = "AItributor", maxTurns = 12, history = [] } = {}) {
  if (!client || typeof client.chat !== "function") {
    throw new Error("agentRuntime requires a ModelClient (createModelClient)");
  }

  /* La même traduction des échecs d'action que chat/bot.js : les petits modèles
     répètent aveuglément une action qui a échoué ; l'erreur dit POURQUOI et
     indique la suite au tour suivant. */
  function feedback(result, summary) {
    if (result && typeof result === "object" && result.ok === false && typeof result.error === "string") {
      const error = result.error;
      const missing = error.match(/Aucun nœud nommé « ([^»]+) »/);
      if (missing) {
        const name = missing[1];
        return (
          `L'action « ${summary} » a ÉCHOUÉ: ${error}. ` +
          `Lis d'abord l'état avec getState (titres EXACTS et ports libres). ` +
          `Si aucun nœud « ${name} » n'existe, propose createNode avec ce titre et le bon type de nœud pour ce que tu voulais câbler, puis propose à nouveau la connexion qui vient d'échouer.`
        );
      }
      if (/existe déjà/.test(error)) {
        return (
          `L'action « ${summary} » a ÉCHOUÉ: ${error}. ` +
          `Ne recrée PAS ce nœud: propose connect avec le titre existant, ou choisis un titre différent si tu veux vraiment un second exemplaire.`
        );
      }
      if (/n'a pas de sortie|n'a pas d'entrée|boucle|déjà en aval/.test(error)) {
        return (
          `L'action « ${summary} » a ÉCHOUÉ: ${error}. ` +
          `Relis l'état avec getState pour les ports disponibles (entrées/sorties libres), propose une connexion valide dans le sens du pipeline, ou réponds si le pipeline demandé est déjà complet.`
        );
      }
      return `L'action « ${summary} » a ÉCHOUÉ: ${error}. Propose une action correctrice, ou réponds si le pipeline demandé est déjà complet.`;
    }
    const resultJson = typeof result === "object" ? JSON.stringify(result) : String(result ?? "{}");
    return `Action « ${summary} » exécutée avec succès. Résultat: ${resultJson}`;
  }

  async function ask(text, { onPropose = null } = {}) {
    const question = String(text || "").trim();
    if (!question) return { answer: null };

    const system = agentSystemPrompt(name);
    const loop = []; // le working set des tours d'outils, ré-écrit à chaque étape
    const maxTurnsBound = Math.max(1, maxTurns);

    for (let turn = 0; turn < maxTurnsBound; turn++) {
      const messages = compactContext([
        { role: "system", content: system },
        ...history.slice(-MAX_HISTORY_MESSAGES),
        { role: "user", content: question },
        ...loop.slice(-MAX_AGENT_LOOP_MESSAGES)
      ]);

      let raw = null;
      try {
        const response = await client.chat({ messages, jsonMode: true });
        raw = response?.content ?? null;
      } catch (error) {
        return { answer: `Erreur d'appel au modèle: ${String(error?.message ?? error)}`, error: true };
      }
      if (!raw) {
        return {
          answer:
            "Le modèle a renvoyé une réponse vide. Réessayez, ou vérifiez le modèle et l'endpoint choisis (le provider peut être en surcharge).",
          error: true
        };
      }

      const obj = extractJson(raw);
      if (!obj) {
        if (turn === maxTurnsBound - 1) break;
        loop.push({ role: "user", content: 'Réponds UNIQUEMENT en JSON ({"action":...} ou {"answer":...}).' });
        continue;
      }

      if (typeof obj.answer === "string" && obj.answer.trim()) {
        const answer = obj.answer.trim();
        history.push({ role: "user", content: question });
        history.push({ role: "assistant", content: answer });
        return { answer };
      }

      if (typeof obj.action === "string" && obj.action.trim()) {
        const action = obj.action.trim();
        const { ok, error, args } = validateAction(action, obj.args);
        if (!ok) {
          loop.push({
            role: "user",
            content: `Action « ${action} » refusée par la validation: ${error}. Propose autre chose ou réponds.`
          });
          continue;
        }
        const summary = summarizeAction(action, args);

        let approved = true;
        if (typeof onPropose === "function") {
          try {
            approved = Boolean(await onPropose({ action, args, summary }));
          } catch (e) {
            approved = false;
          }
        }
        if (!approved) {
          loop.push({
            role: "user",
            content: `Action « ${summary} » REFUSÉE par l'utilisateur. Propose une autre action ou conclus par une réponse.`
          });
          continue;
        }

        /* Approuvée : exécutée ici, uniquement, via le pont. */
        let result;
        try {
          if (!bridge || typeof bridge[action] !== "function") {
            result = { ok: false, error: `L'action « ${action} » n'est pas disponible dans ce navigateur` };
          } else {
            result = await bridge[action](args);
          }
        } catch (e) {
          result = { ok: false, error: String(e?.message ?? e) };
        }
        loop.push({ role: "user", content: feedback(result, summary) });
        continue;
      }

      if (turn === maxTurnsBound - 1) break;
      loop.push({
        role: "user",
        content: 'Objet JSON invalide: il faut une clé "answer" (texte) ou "action" (nom d\'outil). Réponds-en un valide.'
      });
    }

    return { answer: "Je n'ai pas pu mener le pipeline à terme dans le nombre d'étapes permis.", error: true };
  }

  return { ask, get history() { return history; } };
}

