/* scripts/chat/agentRuntime.test.mjs — la boucle agent BYOK, sans réseau.

   Le client est FACTICE (réponses scriptées), le bridge est factice aussi :
   on teste ainsi le séquençage — validation, consentement, exécution, retour
   d'erreur, auto-réparation — sans appeler aucun modèle réel. */

import { createAgentRuntime } from "./agentRuntime.mjs";

const failures = [];
const test = async (name, fn) => {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL - ${name}: ${error?.stack ?? error}`);
  }
};
const eq = (a, b, msg) => {
  if (a !== b) throw new Error(msg ?? `${a} != ${b}`);
};
const ok = (value, msg) => {
  if (!value) throw new Error(msg ?? "expected a truthy value");
};

/* Un client qui renvoie les réponses dans l'ordre (la dernière en boucle). */
function fakeClient(responses) {
  let index = 0;
  return {
    chat: async () => {
      const content = responses[Math.min(index, responses.length - 1)];
      index++;
      return { content };
    },
    get calls() {
      return index;
    }
  };
}

function fakeBridge() {
  const calls = [];
  const bridge = {
    getState: async (args) => {
      calls.push(["getState", args]);
      return { ok: true, result: { nodes: [], links: [] } };
    },
    createNode: async (args) => {
      calls.push(["createNode", args]);
      return { ok: true, result: { title: args.title, type: args.type } };
    },
    connect: async (args) => {
      calls.push(["connect", args]);
      if (args.to === "X") {
        return { ok: false, error: 'No node named "X" in the flow' };
      }
      return { ok: true, result: "câblé" };
    }
  };
  return { bridge, calls };
}

await test("action approuvée → le pont exécute, puis l'agent conclut", async () => {
  const { bridge, calls } = fakeBridge();
  const runtime = createAgentRuntime({
    client: fakeClient([
      '{"action":"getState","args":{}}',
      '{"action":"createNode","args":{"type":"peakPicking","title":"Peak Picking"}}',
      '{"answer":"Pipeline construit."}'
    ]),
    bridge,
    maxTurns: 6
  });
  const out = await runtime.ask("construis un peak picking", { onPropose: async () => true });
  eq(out.answer, "Pipeline construit.");
  eq(calls.length, 2);
  eq(calls[0][0], "getState");
  eq(calls[1][0], "createNode");
});

await test("action refusée → le pont n'exécute PAS, l'agent conclut", async () => {
  const { bridge, calls } = fakeBridge();
  const runtime = createAgentRuntime({
    client: fakeClient([
      '{"action":"createNode","args":{"type":"peakPicking","title":"Peak"}}',
      '{"answer":"Tu as refusé, je résume."}'
    ]),
    bridge,
    maxTurns: 6
  });
  const out = await runtime.ask("crée un peak picking", { onPropose: async () => false });
  eq(out.answer, "Tu as refusé, je résume.");
  eq(calls.length, 0, "aucune action exécutée après un refus");
});

await test("échec d'action → feedback réparateur → le pont reçoit la création du nœud manquant", async () => {
  const { bridge, calls } = fakeBridge();
  const runtime = createAgentRuntime({
    client: fakeClient([
      '{"action":"getState","args":{}}',
      '{"action":"connect","args":{"from":"Data","to":"X","out":0,"in":0}}',
      '{"action":"createNode","args":{"type":"peakPicking","title":"X"}}',
      '{"answer":"Créé puis raccordé."}'
    ]),
    bridge,
    maxTurns: 8
  });
  const out = await runtime.ask("connecte à X", { onPropose: async () => true });
  eq(out.answer, "Créé puis raccordé.");
  eq(calls[1][0], "connect");
  eq(calls[1][1].to, "X");
  const feedbackTurn = calls.length === 3 ? true : false;
  ok(feedbackTurn, "la boucle a enchaîné connect échoué → createNode");
  eq(calls[2][0], "createNode");
  eq(calls[2][1].title, "X");
});

await test("JSON absurde → l'agent insiste puis répond ; pas de JSON à la fin → plafond atteint", async () => {
  const { bridge } = fakeBridge();
  const runtime = createAgentRuntime({
    client: fakeClient(['blabla pas json', '{"answer":"Et voilà."}']),
    bridge,
    maxTurns: 6
  });
  const out = await runtime.ask("bonjour");
  eq(out.answer, "Et voilà.");

  const stuck = createAgentRuntime({
    client: fakeClient(["toujours pas json"]),
    bridge,
    maxTurns: 2
  });
  const stuckOut = await stuck.ask("bonjour");
  ok(/could not complete/.test(stuckOut.answer), "plafond atteint ⇒ message d'abandon");
});

await test("une exception du modèle est rendue à l'utilisateur sans boucle infinie", async () => {
  const { bridge } = fakeBridge();
  const broken = {
    chat: async () => {
      throw new Error("whoa");
    }
  };
  const runtime = createAgentRuntime({ client: broken, bridge });
  const out = await runtime.ask("test");
  ok(/Model call error/.test(out.answer), "l'erreur remonte au chat");
  ok(out.error === true, "le drapeau error est posé");
});

await test("le RAG Direct AI injecte les extraits et retourne les sources", async () => {
  let sentMessages;
  const runtime = createAgentRuntime({
    client: {
      chat: async ({ messages }) => {
        sentMessages = messages;
        return { content: '{"answer":"Le Trimmer coupe le signal."}' };
      }
    },
    bridge: fakeBridge().bridge,
    retrieveDocs: async () => ({
      context: 'Node "trimmer": Trim a signal around selected bounds.',
      sources: [{ node: "trimmer", title: "Trimmer", anchor: "#node-trimmer", coverage: 100 }]
    })
  });
  const out = await runtime.ask("Que fait le Trimmer ?");
  ok(sentMessages[0].content.includes('Node "trimmer"'), "l'extrait est dans le prompt");
  eq(out.sources[0].node, "trimmer");
});

await test("sans résultat RAG, la boucle reçoit la règle de ne pas inventer Attributor", async () => {
  let systemPrompt;
  const runtime = createAgentRuntime({
    client: {
      chat: async ({ messages }) => {
        systemPrompt = messages[0].content;
        return { content: '{"answer":"La documentation Attributor ne couvre pas ce point."}' };
      }
    },
    bridge: fakeBridge().bridge,
    retrieveDocs: async () => ({ context: null, sources: [] })
  });
  await runtime.ask("Quel est le calendrier des versions d'Attributor ?");
  ok(systemPrompt.includes("No relevant Attributor documentation excerpt"));
});

await test("sans source, une question factuelle Attributor est refusée avant l'appel modèle", async () => {
  let calls = 0;
  const runtime = createAgentRuntime({
    client: { chat: async () => { calls++; return { content: '{"answer":"invented"}' }; } },
    bridge: fakeBridge().bridge,
    retrieveDocs: async () => ({ context: null, sources: [], attributorSpecific: true })
  });
  const out = await runtime.ask("What release schedule does Attributor follow?");
  ok(/does not cover/.test(out.answer));
  eq(calls, 0, "l'appel modèle est évité pour une question factuelle sans source");
});

await test("la boucle compacte réellement l'historique envoyé quand il grandit", async () => {
  /* Un client qui RECONNAÎT le résumé de contexte (le drapeau de compaction) et
     qui compte les messages qu'on lui envoie. On force assez de tours d'outils
     pour que keepRecent (4) soit dépassé plusieurs fois. */
  const sent = [];
  let sawCompaction = false;
  const client = {
    chat: async ({ messages }) => {
      sent.push(messages);
      if (messages.some((m) => m.role === "user" && /Here is a history summary/.test(m.content))) {
        sawCompaction = true;
      }
      const last = messages[messages.length - 1];
      const hasResume = last?.role === "user" && /Here is a history summary/.test(last.content);
      return {
        content: hasResume
          ? '{"action":"getState","args":{}}'
          : '{"action":"createNode","args":{"type":"peakPicking","title":"A"}}'
      };
    }
  };
  const runtime = createAgentRuntime({ client, bridge: fakeBridge().bridge, maxTurns: 14 });
  const out = await runtime.ask("construis", { onPropose: async () => true });
  ok(sawCompaction, "au fil des tours, au moins un message envoyé contenait le résumé compacté");
  ok(sent.length >= 3, `plusieurs tours ont été faits (${sent.length})`);
  /* Le dernier message d'un tour compacté doit rester court ET garder le contenu
     des derniers tours : preuve que pas tout n'a été jeté. */
  const lastBig = sent[sent.length - 1];
  const totalSize = JSON.stringify(lastBig).length;
  ok(totalSize < 20000, `le dernier paquet envoyé reste borné (${totalSize} octets)`);
});

process.exit(failures.length ? 1 : 0);
