import {readFileSync} from "node:fs"
import {
    analyseMatchingSource,
    rankCandidatesForTarget,
    resolveMatchingSource,
    defaultRuleOrder,
    MATCHING_RULES
} from "./matchingRules.js"
import {Element, Formula} from "./chemistry.js"

const TABLE = Element.load(JSON.parse(readFileSync(new URL("../data/elements.json", import.meta.url), "utf8")))

function realCandidate(formula) {
    return {
        key: formula.key,
        notation: String(formula),
        mz: formula.mz,
        mass: formula.mass,
        charge: formula.charge,
        molecule: formula.root.moleculeKey,
        coreMolecule: formula.root.coreMoleculeKey,
        logProbability: null,
        formula
    }
}

let passed = 0
const failures = []

function ok(condition, message) {
    if (!condition) throw new Error(message)
}

async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ok   ${name}`) }
    catch (error) { failures.push(name); console.log(`  FAIL ${name}\n       ${error.message}`) }
}

function composition(spec) {
    const map = new Map()
    for (const [symbol, isotopes] of Object.entries(spec)) {
        const element = { symbol }
        map.set(element, new Map(Object.entries(isotopes).map(([A, count]) => [Number(A), count])))
    }
    return map
}

function candidate(key, core, spec, charge = 1) {
    return {
        key,
        notation: key,
        molecule: `${core}${charge > 0 ? "+" : "-"}`,
        coreMolecule: core,
        charge,
        formula: { composition: composition(spec) }
    }
}

function target(index, mz, proposals, intensity = 10) {
    return {
        index,
        mz,
        intensity,
        proposals: proposals.map((proposal, rank) => ({
            key: proposal[0],
            errorPpm: proposal[1],
            logProbability: proposal[2] ?? null,
            rank
        }))
    }
}

function source(candidates, targets) {
    return { candidates: new Map(candidates.map(item => [item.key, item])), targets }
}

console.log("matching rules — ranking and stable marriage")

await test("the mass rule prefers the smallest |ppm|", () => {
    const a = candidate("A", "C6H12O6", { C: { 12: 6 }, H: { 1: 12 }, O: { 16: 6 } })
    const b = candidate("B", "C5H12O6", { C: { 12: 5 }, H: { 1: 12 }, O: { 16: 6 } })
    const t = target(0, 180.0, [["A", 5], ["B", 1]])
    const ctx = analyseMatchingSource(source([a, b], [t]))
    const ranked = rankCandidatesForTarget(t, ctx, ["mass"])
    ok(ranked[0].key === "B", `expected B, got ${ranked[0].key}`)
})

await test("the isotopologue rule can outrank mass when placed first", () => {
    const a = candidate("A", "C6H12O6", { C: { 12: 6 }, H: { 1: 12 }, O: { 16: 6 } })
    const a13 = candidate("A13", "C6H12O6", { C: { 12: 5, 13: 1 }, H: { 1: 12 }, O: { 16: 6 } })
    const b = candidate("B", "C5H12O6", { C: { 12: 5 }, H: { 1: 12 }, O: { 16: 6 } })
    const t0 = target(0, 180.0, [["A", 2], ["B", 1]])
    const t1 = target(1, 181.0, [["A13", 1]])
    const ctx = analyseMatchingSource(source([a, a13, b], [t0, t1]))
    ok(ctx.stats.get("A").partners.size === 1, "A should have one isotope partner")
    ok(ctx.stats.get("B").partners.size === 0, "B should have no isotope partner")
    const rankedMass = rankCandidatesForTarget(t0, ctx, ["mass"])
    ok(rankedMass[0].key === "B", "mass alone picks B")
    const rankedIsotope = rankCandidatesForTarget(t0, ctx, ["isotopologue", "mass"])
    ok(rankedIsotope[0].key === "A", "isotopologue first picks A")
})

await test("the graph-coherence rule prefers a populated core cluster", () => {
    const a = candidate("A", "C6H12O6", { C: { 12: 6 }, H: { 1: 12 }, O: { 16: 6 } })
    const a13 = candidate("A13", "C6H12O6", { C: { 12: 5, 13: 1 }, H: { 1: 12 }, O: { 16: 6 } })
    const b = candidate("B", "C5H12O6", { C: { 12: 5 }, H: { 1: 12 }, O: { 16: 6 } })
    const t0 = target(0, 180.0, [["A", 2], ["B", 1]])
    const t1 = target(1, 181.0, [["A13", 1]])
    const ctx = analyseMatchingSource(source([a, a13, b], [t0, t1]))
    const ranked = rankCandidatesForTarget(t0, ctx, ["cluster", "mass"])
    ok(ranked[0].key === "A", `expected A, got ${ranked[0].key}`)
})

await test("a formula is never married to two peaks", () => {
    const a = candidate("A", "C6H12O6", { C: { 12: 6 }, H: { 1: 12 }, O: { 16: 6 } })
    const b = candidate("B", "C5H12O6", { C: { 12: 5 }, H: { 1: 12 }, O: { 16: 6 } })
    const t0 = target(0, 180.0, [["A", 1], ["B", 10]], 20)
    const t1 = target(1, 181.0, [["A", 2], ["B", 3]], 10)
    const result = resolveMatchingSource(source([a, b], [t0, t1]), { ruleIds: ["mass"] })
    const keys = [...result.byTarget.values()].map(entry => entry.key)
    ok(new Set(keys).size === keys.length, `duplicate marriage: ${keys.join(", ")}`)
    ok(result.byTarget.get(0).key === "A", "target 0 keeps A")
    ok(result.byTarget.get(1).key === "B", "target 1 falls back to B")
})

await test("a manual choice wins when it is still proposed", () => {
    const a = candidate("A", "C6H12O6", { C: { 12: 6 }, H: { 1: 12 }, O: { 16: 6 } })
    const b = candidate("B", "C5H12O6", { C: { 12: 5 }, H: { 1: 12 }, O: { 16: 6 } })
    const t = target(0, 180.0, [["A", 1], ["B", 10]])
    const result = resolveMatchingSource(source([a, b], [t]), {
        ruleIds: ["mass"],
        manual: new Map([[0, "B"]])
    })
    ok(result.byTarget.get(0).key === "B", "manual choice applied")
    ok(result.byTarget.get(0).manual === true, "manual flag set")
})

await test("a manual choice that is no longer proposed is ignored", () => {
    const a = candidate("A", "C6H12O6", { C: { 12: 6 }, H: { 1: 12 }, O: { 16: 6 } })
    const b = candidate("B", "C5H12O6", { C: { 12: 5 }, H: { 1: 12 }, O: { 16: 6 } })
    const t = target(0, 180.0, [["A", 1], ["B", 10]])
    const result = resolveMatchingSource(source([a, b], [t]), {
        ruleIds: ["mass"],
        manual: new Map([[0, "Z"]])
    })
    ok(result.byTarget.get(0).key === "A", "falls back to the stable result")
    ok(result.byTarget.get(0).manual === false, "manual flag cleared")
})

await test("an explicit null keeps the peak engaged", () => {
    const a = candidate("A", "C6H12O6", { C: { 12: 6 }, H: { 1: 12 }, O: { 16: 6 } })
    const t = target(0, 180.0, [["A", 1]])
    const result = resolveMatchingSource(source([a], [t]), {
        ruleIds: ["mass"],
        manual: new Map([[0, null]])
    })
    ok(result.byTarget.get(0).key === null, "no marriage")
})

await test("default rule order covers every registered rule", () => {
    const ids = defaultRuleOrder()
    ok(ids.length === MATCHING_RULES.length, "order length")
    for (const rule of MATCHING_RULES) ok(ids.includes(rule.id), `missing ${rule.id}`)
})

await test("real Formula compositions identify isotope partners and clusters", () => {
    const light = Formula.parse("C6H12O6", TABLE)
    const heavy = light.isotopologue("C", 13)
    const other = Formula.parse("C5H12O6", TABLE)
    const t0 = target(0, light.mz + 0.0001, [["light", 2], ["other", 1.5]])
    const t1 = target(1, heavy.mz + 0.0001, [["heavy", 1]])
    const candidates = [
        realCandidate(light),
        realCandidate(heavy),
        realCandidate(other)
    ].map(candidate => ({...candidate, key: candidate.key === light.key ? "light" : candidate.key === heavy.key ? "heavy" : "other"}))
    const ctx = analyseMatchingSource(source(candidates, [t0, t1]))
    ok(ctx.stats.get("light").partners.size === 1, "light has one isotope partner")
    ok(ctx.stats.get("heavy").partners.has("light"), "heavy names light as partner")
    ok(ctx.stats.get("light").clusterSize === 2, "light shares a core cluster with heavy")
    ok(ctx.stats.get("other").clusterSize === 1, "other is alone")
    const byMass = resolveMatchingSource(source(candidates, [t0, t1]), {ruleIds: ["mass"]})
    ok(byMass.byTarget.get(0).key === "other", "mass alone prefers the closer peak")
    const byIsotope = resolveMatchingSource(source(candidates, [t0, t1]), {
        ruleIds: ["isotopologue", "mass"]
    })
    ok(byIsotope.byTarget.get(0).key === "light", "isotopologue first keeps the carbon cluster")
    ok(byIsotope.byTarget.get(1).key === "heavy", "the labelled peak keeps its isotopologue")
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) process.exitCode = 1
