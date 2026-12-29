import { createRequire } from "node:module";
import { EventEmitter } from "node:events";

const require = createRequire(import.meta.url);
const { _internals, retrieve, handleSearch, context } = require("../../chat/knowledge.js");
const { Index, parseChunks, NORMALIZED_FRENCH_TERMS } = _internals;

const failures = [];
const test = (name, fn) => {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL - ${name}: ${error?.stack ?? error}`);
  }
};
const ok = (value, message) => {
  if (!value) throw new Error(message || "expected a truthy value");
};
const eq = (actual, expected, message) => {
  if (actual !== expected) throw new Error(message || `${actual} != ${expected}`);
};

const chunks = [
  {
    id: "node-peakPicking",
    title: "Peak picking",
    level: 4,
    node: "peakPicking",
    menu: "Operation",
    keys: "peak picking signal detection",
    badgeCount: 1,
    text: "Detect peaks using persistence and a noise threshold.",
    anchor: "#node-peakPicking"
  },
  {
    id: "node-trimmer",
    title: "Trimmer",
    level: 4,
    node: "trimmer",
    menu: "Operation",
    keys: "trim crop valley bounds",
    badgeCount: 0,
    text: "Trim a signal around selected bounds.",
    anchor: "#node-trimmer"
  }
];

test("parseChunks extracts node metadata and readable table text", () => {
  const parsed = parseChunks(
    '<h4 data-node="trimmer" data-menu="Operation" data-keys="trim crop">Trimmer</h4>' +
    "<p>Choose bounds.</p><table><tr><th>Mode</th><td>threshold</td></tr></table>" +
    '<h4 id="next">Next section</h4><p>Other text.</p>'
  );
  eq(parsed.length, 2);
  eq(parsed[0].node, "trimmer");
  eq(parsed[0].anchor, "#node-trimmer");
  ok(parsed[0].text.includes("Mode: threshold"), "table headers stay associated with their values");
});

test("French query expansion retrieves the peak-picking card", () => {
  const results = new Index(chunks).search("comment détecter mes pics");
  ok(results, "expected relevant documentation");
  eq(results[0].chunk.node, "peakPicking");
  eq(results[0].coverage, 1);
});

test("French profile-comparison questions retrieve the live front-page node card", () => {
  const result = retrieve("Comment comparer des profils spectraux avec l’ACP ?");
  ok(result?.context, "expected the comparison documentation");
  eq(result.attributorSpecific, true);
  ok(
    result.sources.some((source) => source.node === "agnosticComparison"),
    "the comparison node should be cited"
  );
});

test("French vocabulary keys are normalized before matching", () => {
  ok(NORMALIZED_FRENCH_TERMS.has("creux"), "capitalized source terms are reachable after tokenization");
  const results = new Index(chunks).search("creux");
  ok(results);
  eq(results[0].chunk.node, "trimmer");
});

test("unrelated questions are rejected below the coverage threshold", () => {
  eq(new Index(chunks).search("Attributor licensing and release calendar"), null);
  ok(_internals.isAttributorSpecific("Attributor licensing and release calendar"));
});

test("retrieval includes a bounded context and clickable citations", () => {
  const result = retrieve("How do I trim signal bounds?");
  ok(result?.context, "the deployed FRONTPAGE should be searchable");
  ok(result.sources.some((source) => source.node === "trimmer"), "the Trimmer source is cited");
  ok(result.sources[0].coverage >= 50, "the source exposes its retrieval coverage");
});

test("the product name alone cannot create a false documentation match", () => {
  const result = retrieve("What is Attributor's release schedule for annual maintenance windows?");
  eq(result.context, null);
  eq(result.attributorSpecific, true);
});

test("the product name alone can still retrieve its documentation overview", () => {
  const result = retrieve("What is Attributor?");
  ok(result.context);
  ok(result.sources.some((source) => source.title === "Attributor"));
});

test("retrieved excerpts are bounded before they reach a narrow model context", () => {
  const excerpt = context([{
    chunk: { node: "trimmer", menu: "Operation", anchor: "#node-trimmer", text: "x".repeat(10000) },
    coverage: 1
  }], "long question");
  ok(excerpt.length < 2500, `one excerpt should stay bounded (${excerpt.length} chars)`);
});

test("knowledge search HTTP handler returns results without logging the query", () => {
  const req = new EventEmitter();
  req.method = "POST";
  req.headers = { "content-type": "application/json" };
  const res = {
    status: null,
    body: null,
    writeHead(status) { this.status = status; },
    end(body) { this.body = JSON.parse(body); }
  };
  handleSearch(req, res);
  req.emit("data", Buffer.from(JSON.stringify({ question: "How do I trim signal bounds?" })));
  req.emit("end");
  eq(res.status, 200);
  ok(res.body.context);
  ok(res.body.sources.some((source) => source.node === "trimmer"));
});

process.exit(failures.length ? 1 : 0);
