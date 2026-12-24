import assert from "node:assert/strict"
import {fitDistribution,compareModels,chiSquareSurvival} from "./distributionFit.js"
import {evaluateDistribution} from "./distributionFitKernel.js"

const x=Float64Array.from({length:14},(_,index)=>index+1)
const y=Float64Array.from(x,value=>7*(1-0.73)*0.73**(value-1))
const fit=await fitDistribution(x,y,{model:"flory_schulz"})
assert.ok(Math.abs(fit.parameters.a-0.73)<1e-6,`unexpected Flory parameter ${fit.parameters.a}`)
assert.ok(fit.rmse<1e-10,`unexpected RMSE ${fit.rmse}`)
assert.ok(fit.r2>0.999999)
assert.ok(fit.chi2Red<1e-18)
assert.equal(fit.x.length,x.length)

const compared=await compareModels(x,y,["schulz_zimm","flory_schulz"])
assert.equal(compared.best.model,"flory_schulz")
assert.equal(compared.fits.length,2)

const invalidFiltered=await fitDistribution(
    Float64Array.from([0,1,2,3,4,5]),
    Float64Array.from([10,8,5,3,2,1]),
    {model:"flory_schulz"}
)
assert.equal(invalidFiltered.dropped,1)
assert.equal(invalidFiltered.x[0],1)

const szX=Float64Array.from({length:25},(_,index)=>index+1)
const schulzY=Float64Array.from(szX,index=>evaluateDistribution("schulz_zimm",index,[4,3,300],{m0:75,massUnit:14,xIsIndex:true}))
const schulzFit=await fitDistribution(szX,schulzY,{
    model:"schulz_zimm",m0:75,massUnit:14,xIsIndex:true
})
assert.ok(Math.abs(schulzFit.parameters.z-3)<0.02,`unexpected Schulz-Zimm z=${schulzFit.parameters.z}`)
assert.ok(Math.abs(schulzFit.parameters.Mn-300)<0.2,`unexpected Schulz-Zimm Mn=${schulzFit.parameters.Mn}`)
assert.ok(schulzFit.yPred.every(Number.isFinite))

const wesslauY=Float64Array.from(x,index=>evaluateDistribution("wesslau",index,[5,1.08,6],{
    m0:80,massUnit:14,xIsIndex:true,poissonLimit:true,trials:1e9
}))
const wesslauFit=await fitDistribution(x,wesslauY,{model:"wesslau",m0:80,massUnit:14,xIsIndex:true})
assert.ok(Math.abs(wesslauFit.parameters.alpha-1.08)<1e-5)
assert.ok(Math.abs(wesslauFit.parameters.mu-6)<1e-4)
await assert.rejects(
    fitDistribution(x,wesslauY,{
        model:"wesslau",m0:80,xIsIndex:true,poisson_limit:false,N:5,
        bounds:{mu:[0.01,6]}
    }),
    /mu < N/
)
await assert.rejects(
    fitDistribution(x,y,{model:"flory_schulz",bounds:{a:[0,1]}}),
    /0 < a < 1/
)

const measuredMass=Float64Array.from({length:20},(_,index)=>80+(index+1)*14)
const measuredWesslauY=Float64Array.from(measuredMass,mass=>evaluateDistribution("wesslau",mass,[5,1.08,6],{m0:80}))
const measuredWesslau=await fitDistribution(measuredMass,measuredWesslauY,{model:"wesslau",m0:80})
assert.ok(Math.abs(measuredWesslau.parameters.alpha-1.08)<1e-5)
assert.ok(Math.abs(measuredWesslau.parameters.mu-6)<1e-4)

/* ------------------------------------------------------------------
   Variance modes: `unit` must reproduce the legacy unweighted SSE/dof,
   and the χ² must be recomputed by hand from the reported yPred.
   ------------------------------------------------------------------ */
const unitFit=await fitDistribution(x,y,{model:"flory_schulz",variance:"unit"})
const unitChi2Manual=y.reduce((sum,observed,index)=>{
    const residual=yPredFor(unitFit,index)-observed
    return sum+residual*residual
},0)
function yPredFor(result,index){
    return result.yPred[index]
}
assert.ok(Math.abs(unitFit.chi2-unitChi2Manual)<1e-6,`unit chi2=${unitFit.chi2} vs manual ${unitChi2Manual}`)
assert.equal(unitFit.options.variance,"unit")
const unitChi2RedManual=unitFit.chi2/(unitFit.x.length-2)
assert.ok(Math.abs(unitFit.chi2Red-unitChi2RedManual)<1e-9)

const poissonFit=await fitDistribution(x,y,{model:"flory_schulz",variance:"poisson"})
const poissonChi2Manual=y.reduce((sum,observed,index)=>{
    const residual=poissonFit.yPred[index]-observed
    return sum+residual*residual/Math.max(poissonFit.yPred[index],1e-12)
},0)
assert.ok(Math.abs(poissonFit.chi2-poissonChi2Manual)<1e-6,`poisson chi2=${poissonFit.chi2} vs manual ${poissonChi2Manual}`)
assert.equal(poissonFit.options.variance,"poisson")
assert.ok(poissonFit.pValue!==null&&Number.isFinite(poissonFit.pValue))

const neymanFit=await fitDistribution(x,y,{model:"flory_schulz",variance:"neyman"})
assert.equal(neymanFit.options.variance,"neyman")
assert.ok(Number.isFinite(neymanFit.chi2)&&neymanFit.pValue!==null)

await assert.rejects(
    fitDistribution(x,y,{model:"flory_schulz",variance:"plank"}),
    /variance must be one of/
)

/* ------------------------------------------------------------------
   χ² survival Q(dof/2, χ²/2) against closed-form references:
   dof=2 → p=exp(-χ²/2), dof=1, χ²=1 → erfc(1/√2), boundary values.
   ------------------------------------------------------------------ */
assert.ok(Math.abs(chiSquareSurvival(2,4)-Math.exp(-2))<1e-6,`dof=2 chi2=4 ${chiSquareSurvival(2,4)}`)
assert.ok(Math.abs(chiSquareSurvival(1,1)-0.31731050786291415)<1e-5,`dof=1 chi2=1 ${chiSquareSurvival(1,1)}`)
assert.equal(chiSquareSurvival(4,0),1)
assert.ok(chiSquareSurvival(10,1e9)<1e-12)
assert.equal(chiSquareSurvival(0,4),null)
assert.equal(chiSquareSurvival(-2,4),null)
assert.equal(chiSquareSurvival(4,NaN),null)
// survival must be monotone decreasing in χ² for a fixed dof
assert.ok(chiSquareSurvival(5,2)>chiSquareSurvival(5,8))

/* ------------------------------------------------------------------
   Heteroscedastic Poisson counts: the weighted fit must leave a reduced
   χ² near 1 (over-dispersed unit fits give a χ²red far larger).
   ------------------------------------------------------------------ */
let state=42n
const rand=()=>{
    state=(state*6364136223846793005n+1442695040888963407n)&0xFFFFFFFFFFFFFFFFn
    return Number(state>>33n)/Number(1n<<31n)
}
const poissonSample=lambda=>{
    const limit=Math.exp(-lambda)
    let k=0
    let product=1
    do{
        k++
        product*=rand()
    }while(product>limit)
    return k-1
}
const noisyX=Float64Array.from({length:12},(_,index)=>index+1)
const noisyY=Float64Array.from(noisyX,k=>poissonSample(15*(1-0.62)*0.62**(k-1)))
const weighted=await fitDistribution(noisyX,noisyY,{model:"flory_schulz",variance:"poisson"})
assert.ok(Math.abs(weighted.parameters.a-0.62)<0.1,`poisson-weighted a=${weighted.parameters.a}`)
assert.ok(weighted.chi2Red>0.2&&weighted.chi2Red<4,`poisson chi2Red=${weighted.chi2Red}`)
assert.ok(weighted.pValue>0&&weighted.pValue<=1)
// The Poisson fit minimises the Pearson statistic, so a unit fit of the same
// data must sit at an EQUAL or WORSE Pearson χ² (with a small tolerance).
const unweighted=await fitDistribution(noisyX,noisyY,{model:"flory_schulz",variance:"unit"})
const unitPearson=noisyY.reduce((sum,observed,index)=>{
    const residual=unweighted.yPred[index]-observed
    return sum+residual*residual/Math.max(unweighted.yPred[index],1e-12)
},0)/(noisyX.length-2)
assert.ok(unitPearson>=weighted.chi2Red-0.5,
    `unit Pearson ${unitPearson} below weighted ${weighted.chi2Red}`)

console.log("distribution fitting recovers all models and compares them with AICc")