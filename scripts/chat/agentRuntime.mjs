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
const FLOW_ACTION_REQUEST = /\b(create|build|add|connect|wire|configure|set|change|resolve|run|arrange|cree|creer|construis|construire|ajoute|connecte|relie|regle|parametre|resous|lance|organise)\b/i;

function isFlowActionRequest(question) {
  return FLOW_ACTION_REQUEST.test(String(question).normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
}

export function createAgentRuntime({ client, bridge, retrieveDocs = null, name = "AItributor", maxTurns = 12, history = [] } = {}) {
  if (!client || typeof client.chat !== "function") {
    throw new Error("agentRuntime requires a ModelClient (createModelClient)");
  }

  /* La même traduction des échecs d'action que chat/bot.js : les petits modèles
     répètent aveuglément une action qui a échoué ; l'erreur dit POURQUOI et
     indique la suite au tour suivant. */
  function feedback(result, summary) {
    if (result && typeof result === "object" && result.ok === false && typeof result.error === "string") {
      const error = result.error;
      const missing = error.match(/No node named "([^"]+)"/);
      if (missing) {
        const name = missing[1];
        return (
          `Action "${summary}" FAILED: ${error}. ` +
          `Read the state with getState first (EXACT titles and free ports). ` +
          `If no node named "${name}" exists, propose createNode with that title and the right node type for what you wanted to wire, then propose again the connection that just failed.`
        );
      }
      if (/already exists/.test(error)) {
        return (
          `Action "${summary}" FAILED: ${error}. ` +
          `Do NOT create this node again: propose connect with the existing title, or choose a different title if you really want a second copy.`
        );
      }
      if (/has no output|has no input|loop|already downstream/.test(error)) {
        return (
          `Action "${summary}" FAILED: ${error}. ` +
          `Reload the state with getState for available ports (free inputs/outputs), propose a valid connection in the pipeline direction, or answer if the requested pipeline is already complete.`
        );
      }
      return `Action "${summary}" FAILED: ${error}. Propose a corrective action, or answer if the requested pipeline is already complete.`;
    }
    const resultJson = typeof result === "object" ? JSON.stringify(result) : String(result ?? "{}");
    return `Action "${summary}" executed successfully. Result: ${resultJson}`;
  }

  async function ask(text, { onPropose = null } = {}) {
    const question = String(text || "").trim();
    if (!question) return { answer: null };

    let sources = null;
    let system = agentSystemPrompt(name);
    if (typeof retrieveDocs === "function") {
      let docs;
      try {
        docs = await retrieveDocs(question);
      } catch (error) {
        return {
          answer: `Documentation search error: ${String(error?.message ?? error)}`,
          error: true
        };
      }
      if (docs?.attributorSpecific && !docs?.context && !isFlowActionRequest(question)) {
        return {
          answer: "The Attributor documentation does not cover this point.",
          sources: [],
          error: true
        };
      }
      if (docs?.context) {
        sources = Array.isArray(docs.sources) ? docs.sources : [];
        system +=
          "\n\nDOCUMENTATION RULES:\nFor Attributor-specific facts, use only the documentation excerpts below. If they do not cover the requested detail, say so instead of guessing. For general topics, answer normally. You may still use flow tools to inspect or operate on the user's actual flow.\n\n" +
          docs.context;
      } else {
        system +=
          "\n\nDOCUMENTATION RULES:\nNo relevant Attributor documentation excerpt was found for this question. Do not invent Attributor-specific facts; say the documentation does not cover them. You may still use flow tools to inspect or operate on the user's actual flow, and answer general-topic questions normally.";
      }
    }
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
        return { answer: `Model call error: ${String(error?.message ?? error)}`, error: true };
      }
      if (!raw) {
        return {
          answer:
            "The model returned an empty response. Try again, or check the chosen model and endpoint (the provider may be overloaded).",
          error: true
        };
      }

      const obj = extractJson(raw);
      if (!obj) {
        if (turn === maxTurnsBound - 1) break;
        loop.push({ role: "user", content: 'Reply ONLY with JSON ({"action":...} or {"answer":...}).' });
        continue;
      }

      if (typeof obj.answer === "string" && obj.answer.trim()) {
        const answer = obj.answer.trim();
        history.push({ role: "user", content: question });
        history.push({ role: "assistant", content: answer });
        return { answer, sources };
      }

      if (typeof obj.action === "string" && obj.action.trim()) {
        const action = obj.action.trim();
        const { ok, error, args } = validateAction(action, obj.args);
        if (!ok) {
          loop.push({
            role: "user",
            content: `Action "${action}" rejected by validation: ${error}. Propose something else or answer.`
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
            content: `Action "${summary}" REJECTED by the user. Propose another action or conclude with an answer.`
          });
          continue;
        }

        /* Approuvée : exécutée ici, uniquement, via le pont. */
        let result;
        try {
          if (!bridge || typeof bridge[action] !== "function") {
            result = { ok: false, error: `Action "${action}" is not available in this browser` };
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
        content: 'Invalid JSON object: it needs an "answer" (text) or "action" (tool name) key. Reply with a valid one.'
      });
    }

    return { answer: "I could not complete the pipeline within the allowed number of steps.", error: true };
  }

  return { ask, get history() { return history; } };
}

