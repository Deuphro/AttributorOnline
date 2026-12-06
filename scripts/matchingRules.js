/* Pure matching engine for the Matching center.

   A source is one spectrum:
     targets  : measured peaks, each carrying its `proposals` (candidates)
     candidates: the formula entries those proposals point at

   The engine never touches the DOM and never mutates a FormulaCollection.
   It ranks each target's candidates according to an ORDERED list of rules
   (the first enabled rule dominates, the next one breaks ties, and so on)
   and then runs a Gale-Shapley stable marriage so that a formula is never
   married to two peaks at once. */

/* ------------------------------------------------------------------ */
/* composition helpers (mirror those of funnelMask, but self-contained) */

function atomsOf(formula) {
    const atoms = new Map()
    for (const [element, byA] of formula?.composition ?? []) {
        const counts = new Map()
        for (const [A, count] of byA) if (count) counts.set(A, count)
        if (counts.size) atoms.set(element.symbol, counts)
    }
    return atoms
}

function atomsSignature(atoms) {
    const symbols = [...atoms.keys()].sort()
    const parts = []
    for (const symbol of symbols) {
        const byA = atoms.get(symbol)
        const codes = [...byA.entries()].filter(([, count]) => count)
            .sort((a, b) => a[0] - b[0])
        if (!codes.length) continue
        parts.push(`${symbol}:${codes.map(([A, count]) => `${A}=${count}`).join(",")}`)
    }
    return parts.join("|")
}

function convertOne(atoms, symbol, fromA, toA) {
    const byA = atoms.get(symbol)
    if (!byA) return null
    const from = byA.get(fromA) ?? 0
    if (from < 1) return null
    const copy = new Map()
    for (const [key, value] of atoms) copy.set(key, new Map(value))
    const target = copy.get(symbol)
    const remaining = from - 1
    if (remaining > 0) target.set(fromA, remaining)
    else target.delete(fromA)
    target.set(toA, (target.get(toA) ?? 0) + 1)
    return copy
}

function groupKeyOf(candidate) {
    const core = candidate?.coreMolecule ?? candidate?.molecule ?? null
    const charge = Number.isFinite(candidate?.charge) ? candidate.charge : 0
    return `${core ?? "?"}\u0000${charge}`
}

function prepareCandidates(source) {
    const raw = source?.candidates instanceof Map
        ? [...source.candidates.values()]
        : [...(source?.candidates ?? [])]
    const list = []
    for (const candidate of raw) {
        if (!candidate || typeof candidate.key !== "string") continue
        if (!(candidate.atoms instanceof Map))
            candidate.atoms = candidate.formula ? atomsOf(candidate.formula) : new Map()
        if (typeof candidate.signature !== "string")
            candidate.signature = atomsSignature(candidate.atoms)
        list.push(candidate)
    }
    return list
}

/* Every pair of candidates that differ by exactly ONE isotope substitution.
   The index is by composition signature, so a group of N costs at most
   N * (symbols * isotopes) lookups instead of N² comparisons. */
function isotopePartnersByKey(candidates) {
    const index = new Map()
    const isotopesBySymbol = new Map()
    for (const candidate of candidates) {
        index.set(candidate.signature, candidate)
        for (const [symbol, byA] of candidate.atoms) {
            let set = isotopesBySymbol.get(symbol)
            if (!set) { set = new Set(); isotopesBySymbol.set(symbol, set) }
            for (const A of byA.keys()) set.add(A)
        }
    }
    const partners = new Map()
    for (const candidate of candidates) {
        const found = new Set()
        for (const [symbol, byA] of candidate.atoms) {
            const out = isotopesBySymbol.get(symbol)
            if (!out) continue
            for (const [fromA, count] of byA) {
                if (!count) continue
                for (const toA of out) {
                    if (toA === fromA) continue
                    const sibling = convertOne(candidate.atoms, symbol, fromA, toA)
                    if (!sibling) continue
                    const match = index.get(atomsSignature(sibling))
                    if (match && match.key !== candidate.key) found.add(match.key)
                }
            }
        }
        partners.set(candidate.key, found)
    }
    return partners
}

export function analyseMatchingSource(source) {
    const candidates = prepareCandidates(source)
    const byKey = new Map(candidates.map(candidate => [candidate.key, candidate]))
    const stats = new Map()
    for (const candidate of candidates) {
        stats.set(candidate.key, {
            key: candidate.key,
            proposedCount: 0,
            partners: new Set(),
            clusterSize: 1
        })
    }
    for (const target of source?.targets ?? []) {
        for (const proposal of target?.proposals ?? []) {
            const record = stats.get(proposal?.key)
            if (record) record.proposedCount++
        }
    }
    const groups = new Map()
    for (const candidate of candidates) {
        const groupKey = groupKeyOf(candidate)
        let list = groups.get(groupKey)
        if (!list) { list = []; groups.set(groupKey, list) }
        list.push(candidate)
    }
    for (const list of groups.values()) {
        const partners = isotopePartnersByKey(list)
        for (const candidate of list) {
            const record = stats.get(candidate.key)
            record.clusterSize = list.length
            record.partners = partners.get(candidate.key) ?? new Set()
        }
    }
    return { candidates, byKey, stats, groups }
}

/* ------------------------------------------------------------------ */
/* rules                                                              */

const LOW = -1e12

export const MATCHING_RULES = [
    {
        id: "mass",
        label: "Mass proximity",
        description: "Prefer the candidate whose theoretical m/z is closest to the measured peak.",
        score: ({ proposal }) => Number.isFinite(proposal?.errorPpm) ? -Math.abs(proposal.errorPpm) : LOW
    },
    {
        id: "isotopologue",
        label: "Isotopologue present",
        description: "Prefer a formula whose isotope sibling is also proposed somewhere in the spectrum.",
        score: ({ candidate, ctx }) => ctx.stats.get(candidate?.key)?.partners.size ?? 0
    },
    {
        id: "cluster",
        label: "Graph coherence",
        description: "Prefer formulas that belong to a populated core-molecule cluster (stoichiometric graph).",
        score: ({ candidate, ctx }) => ctx.stats.get(candidate?.key)?.clusterSize ?? 1
    },
    {
        id: "probability",
        label: "Log probability",
        description: "Prefer the candidate with the higher a-priori log probability.",
        score: ({ proposal, candidate }) => {
            if (Number.isFinite(proposal?.logProbability)) return proposal.logProbability
            if (Number.isFinite(candidate?.logProbability)) return candidate.logProbability
            return LOW
        }
    },
    {
        id: "uniqueness",
        label: "Specificity",
        description: "Prefer a candidate proposed for fewer peaks: a specific explanation beats a ubiquitous one.",
        score: ({ candidate, ctx }) => {
            const count = ctx.stats.get(candidate?.key)?.proposedCount ?? 1
            return 1 / Math.max(1, count)
        }
    },
    {
        id: "rank",
        label: "Original cribble rank",
        description: "Prefer the order the attribution engine produced (mass error, then probability).",
        score: ({ proposal }) => -(Number.isInteger(proposal?.rank) ? proposal.rank : 0)
    }
]

export function matchingRuleById(id) {
    return MATCHING_RULES.find(rule => rule.id === id) ?? null
}

export function defaultRuleOrder() {
    return MATCHING_RULES.map(rule => rule.id)
}

/* ------------------------------------------------------------------ */
/* preferences                                                        */

function finiteScore(value) {
    if (Number.isFinite(value)) return value
    return value === Infinity ? 1e15 : LOW
}

function scoreItem(item, rules) {
    const scores = []
    for (const rule of rules) scores.push(finiteScore(rule.score(item)))
    return scores
}

function compareScored(a, b, rules) {
    for (let index = 0; index < rules.length; index++) {
        const diff = b.scores[index] - a.scores[index]
        if (diff) return diff
    }
    const rankA = Number.isInteger(a.proposal?.rank) ? a.proposal.rank : 0
    const rankB = Number.isInteger(b.proposal?.rank) ? b.proposal.rank : 0
    if (rankA !== rankB) return rankA - rankB
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
}

export function rankCandidatesForTarget(target, ctx, ruleIds) {
    const rules = (ruleIds ?? [])
        .map(matchingRuleById)
        .filter(Boolean)
    const seen = new Set()
    const items = []
    for (const proposal of target?.proposals ?? []) {
        const key = proposal?.key
        if (typeof key !== "string" || seen.has(key)) continue
        const candidate = ctx.byKey.get(key)
        if (!candidate) continue
        seen.add(key)
        const item = { target, proposal, candidate, key, ctx }
        item.scores = scoreItem(item, rules)
        items.push(item)
    }
    items.sort((a, b) => compareScored(a, b, rules))
    items.forEach((item, rank) => { item.rank = rank })
    return items
}

function candidatePreferenceMap(targets, proposalsByTarget) {
    const proposing = new Map()
    for (const target of targets) {
        const list = proposalsByTarget.get(target.index) ?? []
        for (const item of list) {
            let bucket = proposing.get(item.key)
            if (!bucket) { bucket = []; proposing.set(item.key, bucket) }
            bucket.push(item)
        }
    }
    const preferences = new Map()
    for (const [key, bucket] of proposing) {
        bucket.sort((a, b) => {
            const left = Math.abs(a.proposal?.errorPpm ?? Infinity)
            const right = Math.abs(b.proposal?.errorPpm ?? Infinity)
            if (left !== right) return left - right
            const intensityLeft = Number.isFinite(a.target?.intensity) ? a.target.intensity : 0
            const intensityRight = Number.isFinite(b.target?.intensity) ? b.target.intensity : 0
            if (intensityLeft !== intensityRight) return intensityRight - intensityLeft
            return (a.target?.index ?? 0) - (b.target?.index ?? 0)
        })
        const ranks = new Map()
        bucket.forEach((item, rank) => ranks.set(item.target.index, rank))
        preferences.set(key, ranks)
    }
    return preferences
}

/* ------------------------------------------------------------------ */
/* stable marriage (Gale-Shapley, targets propose)                    */

export function stableMarriage({ prefs, candidatePrefs }) {
    const free = []
    const next = new Map()
    for (const [target, list] of prefs) {
        if (list.length) { free.push(target); next.set(target, 0) }
    }
    const heldByCandidate = new Map()
    const assigned = new Map()
    while (free.length) {
        const target = free.shift()
        const list = prefs.get(target) ?? []
        const index = next.get(target) ?? 0
        if (index >= list.length) continue
        const key = list[index]
        next.set(target, index + 1)
        if (!heldByCandidate.has(key)) {
            heldByCandidate.set(key, target)
            assigned.set(target, key)
            continue
        }
        const current = heldByCandidate.get(key)
        const ranks = candidatePrefs.get(key)
        const newRank = ranks?.has(target) ? ranks.get(target) : Infinity
        const currentRank = ranks?.has(current) ? ranks.get(current) : Infinity
        if (newRank < currentRank) {
            assigned.delete(current)
            assigned.set(target, key)
            heldByCandidate.set(key, target)
            free.push(current)
        } else {
            free.push(target)
        }
    }
    return assigned
}

/* Resolve one source. `manual` maps a target index to a chosen key (or null
   to leave it engaged), exactly like the isotopic-mask inspection choices. A
   manual key that is no longer proposed is ignored and the stable result
   stands. */
export function resolveMatchingSource(source, { ruleIds, manual = null } = {}) {
    const ctx = analyseMatchingSource(source)
    const rules = (ruleIds ?? defaultRuleOrder()).filter(id => matchingRuleById(id))
    const targets = [...(source?.targets ?? [])]
    const ranked = new Map()
    for (const target of targets) {
        ranked.set(target.index, rankCandidatesForTarget(target, ctx, rules))
    }
    const prefs = new Map()
    for (const target of targets) {
        prefs.set(target.index, (ranked.get(target.index) ?? []).map(item => item.key))
    }
    const candidatePrefs = candidatePreferenceMap(targets, ranked)
    const assigned = stableMarriage({ prefs, candidatePrefs })
    const byTarget = new Map()
    for (const target of targets) {
        const items = ranked.get(target.index) ?? []
        const proposalKeys = new Set(items.map(item => item.key))
        let key = assigned.get(target.index) ?? null
        let manualApplied = false
        if (manual instanceof Map && manual.has(target.index)) {
            const chosen = manual.get(target.index)
            if (chosen === null) { key = null; manualApplied = true }
            else if (typeof chosen === "string" && proposalKeys.has(chosen)) {
                key = chosen
                manualApplied = true
            }
        }
        const item = key ? items.find(entry => entry.key === key) ?? null : null
        byTarget.set(target.index, {
            target,
            key,
            manual: manualApplied,
            item,
            candidates: items
        })
    }
    return { ctx, rules, targets, byTarget, assigned }
}

export function formatScore(value) {
    if (!Number.isFinite(value)) return "—"
    if (Math.abs(value) >= 1000) return value.toExponential(1)
    return value.toPrecision(3).replace(/0+$/, "").replace(/\.$/, "")
}
