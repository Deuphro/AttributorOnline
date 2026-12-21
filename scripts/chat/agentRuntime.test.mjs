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
        return { ok: false, error: 'Aucun nœud nommé « X » dans le flow' };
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
  ok(/n'ai pas pu mener/.test(stuckOut.answer), "plafond atteint ⇒ message d'abandon");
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
  ok(/Erreur d'appel au modèle/.test(out.answer), "l'erreur remonte au chat");
  ok(out.error === true, "le drapeau error est posé");
});

process.exit(failures.length ? 1 : 0);
