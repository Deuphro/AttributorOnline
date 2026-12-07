import {
    classifyMarriageChange,
    marriageDeltaForTarget,
    analyseMarriageDeltas,
    MARRIAGE_DELTA_ORDER,
    MARRIAGE_DELTA_META
} from "./marriageDeltas.js"
import {resolveMatchingSource} from "./matchingRules.js"

let passed = 0
const failures = []

function ok(condition, message) {
    if (!condition) throw new Error(message)
}

async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ok   ${name}`) }
    catch (error) { failures.push(name); console.log(`  FAIL ${name}\n       ${error.message}`) }
}

function entry(index, original, resolved, manual = false) {
    return {
        target: { index, mz: 100 + index, marriage: original },
        key: resolved,
        manual
    }
}

console.log("marriage deltas — how a resolve changes the marriages of a source")

await test("an identical marriage is classified as unchanged", () => {
    ok(classifyMarriageChange("A", "A") === "same", "same key")
    ok(classifyMarriageChange(null, null) === "same", "both missing")
    ok(classifyMarriageChange(undefined, undefined) === "same", "both undefined")
})

await test("a different string marriage is a re-match", () => {
    ok(classifyMarriageChange("A", "B") === "changed", `got ${classifyMarriageChange("A", "B")}`)
    ok(classifyMarriageChange(undefined, "B") === "added", `got ${classifyMarriageChange(undefined, "B")}`)
    ok(classifyMarriageChange("A", null) === "removed", `got ${classifyMarriageChange("A", null)}`)
})

await test("a manual override wins over every automatic category", () => {
    ok(classifyMarriageChange("A", "A", true) === "manual", "same key but pinned")
    ok(classifyMarriageChange("A", "B", true) === "manual", "changed key but pinned")
    ok(classifyMarriageChange("A", null, true) === "manual", "engaged only by hand")
})

await test("marriageDeltaForTarget reads the resolved-source entry shape", () => {
    ok(marriageDeltaForTarget(entry(0, "A", "A")) === "same", "incoming kept")
    ok(marriageDeltaForTarget(entry(1, "A", "B")) === "changed", "automatic re-match")
    ok(marriageDeltaForTarget(entry(2, "A", "B", true)) === "manual", "manual marks manual")
    ok(marriageDeltaForTarget(entry(3, null, "B")) === "added", "newly married")
    ok(marriageDeltaForTarget(entry(4, "A", null)) === "removed", "engaged only")
    ok(marriageDeltaForTarget(entry(5, null, null)) === "same", "stayed engaged-only")
})

await test("a collection point without an incoming marriage property counts as added when resolved", () => {
    const bare = { target: { index: 6, mz: 106 }, key: "B", manual: false }
    ok(marriageDeltaForTarget(bare) === "added", `got ${marriageDeltaForTarget(bare)}`)
})

await test("analyseMarriageDeltas counts and indexes a filtered view", () => {
    const result = {
        byTarget: new Map([
            [0, entry(0, "A", "A")],
            [1, entry(1, "A", "B")],
            [2, entry(2, "A", "B", true)],
            [3, entry(3, null, "B")],
            [4, entry(4, "A", null)],
            [5, entry(5, null, null)]
        ])
    }
    const deltas = analyseMarriageDeltas(result)
    ok(deltas.counts.get("same") === 2, `same=${deltas.counts.get("same")}`)
    ok(deltas.counts.get("changed") === 1, `changed=${deltas.counts.get("changed")}`)
    ok(deltas.counts.get("manual") === 1, `manual=${deltas.counts.get("manual")}`)
    ok(deltas.counts.get("added") === 1, `added=${deltas.counts.get("added")}`)
    ok(deltas.counts.get("removed") === 1, `removed=${deltas.counts.get("removed")}`)
    ok(deltas.modified === 4, `modified=${deltas.modified}`)
    ok(deltas.unchanged === 2, `unchanged=${deltas.unchanged}`)
    ok(deltas.total === 6, `total=${deltas.total}`)
    ok(deltas.byTargetDelta.get(1) === "changed", "indexed per target")
    ok(deltas.byTargetDelta.get(4) === "removed", "indexed per target")
})

await test("the ordered categories cover every label and every entry", () => {
    ok(MARRIAGE_DELTA_ORDER.length === 5, "five categories")
    for (const id of MARRIAGE_DELTA_ORDER) {
        ok(MARRIAGE_DELTA_META[id]?.label?.length, `meta for ${id}`)
        ok(classifyMarriageChange("A", "A") !== id || id === "same",
            `${id} is never an automatic fallthrough`)
    }
})

await test("real resolveMatchingSource output feeds the delta analysis", () => {
    const candidate = (key, mz) => ({key, notation: key, mz, mass: mz - 1, charge: 1, logProbability: null})
    const target = (index, mz, proposalPpmPairs, marriage) => ({
        index,
        mz,
        intensity: 10,
        proposals: proposalPpmPairs.map(([key, errorPpm], rank) => ({
            key, errorPpm, logProbability: null, rank
        })),
        marriage
    })
    const A = candidate("A", 180.05)
    const B = candidate("B", 180.10)
    const C = candidate("C", 200.0)
    const D = candidate("D", 190.05)
    const t0 = target(0, 180.06, [["A", 5], ["B", 1]], "A")   // mass rule → B, re-married
    const t1 = target(1, 180.05, [["A", 0]], "A")             // keeps A
    const t2 = target(2, 200.01, [["C", 2]], undefined)       // newly married to C
    const t3 = target(3, 190.06, [["D", 0]], "B")             // obsolete incoming → D
    const t4 = target(4, 180.05, [["A", 0]], "A")             // manual pin on A
    const t5 = target(5, 179.05, [], "A")                     // left engaged only
    const source = {
        candidates: new Map([[A.key, A], [B.key, B], [C.key, C], [D.key, D]]),
        targets: [t0, t1, t2, t3, t4, t5]
    }
    const result = resolveMatchingSource(source, {
        ruleIds: ["mass"],
        manual: new Map([[4, "A"]])
    })
    ok(result.byTarget.get(0).key === "B", "t0 re-married to B")
    ok(result.byTarget.get(2).key === "C", "t2 married to C")
    ok(result.byTarget.get(3).key === "D", "t3 re-married to D")
    ok(result.byTarget.get(5).key === null, "t5 left engaged only")
    const deltas = analyseMarriageDeltas(result)
    ok(deltas.counts.get("same") === 1, `same=${deltas.counts.get("same")}`)
    ok(deltas.counts.get("changed") === 2, `changed=${deltas.counts.get("changed")}`)
    ok(deltas.counts.get("manual") === 1, `manual=${deltas.counts.get("manual")}`)
    ok(deltas.counts.get("added") === 1, `added=${deltas.counts.get("added")}`)
    ok(deltas.counts.get("removed") === 1, `removed=${deltas.counts.get("removed")}`)
    ok(deltas.modified === 5, `modified=${deltas.modified}`)
    ok(deltas.byTargetDelta.get(0) === "changed", "index 0 changed")
    ok(deltas.byTargetDelta.get(4) === "manual", "index 4 manual")
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) process.exitCode = 1
