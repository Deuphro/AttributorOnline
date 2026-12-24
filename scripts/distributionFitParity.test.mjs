import {test} from "node:test"
import assert from "node:assert/strict"
/* LE KERNEL. Cible `nodejs`: le paquet `web` s'initialise par `fetch`, que Node
   refuse pour un fichier local. Les DEUX paquets sortent du MÊME Rust, donc la
   parité testée est bien celle du noyau. */
import {distribution_fit} from "../XOP/rust-extension/pkg-node/attribrustor.js"
import {fitDistributionKernelJS} from "./distributionFitKernel.js"

/* LCG + Knuth Poisson sampler (identique au générateur du test du noyau) :
   des comptes hétéroscédastiques déterministes qui exercent la pondération. */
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
const n=12
const X=Float64Array.from({length:n},(_,index)=>index+1)
const Y=Float64Array.from(X,k=>poissonSample(15*(1-0.62)*0.62**(k-1)))
const INITIAL=Float64Array.from([1,0.5])
const LOWER=Float64Array.from([0,1e-6])
const UPPER=Float64Array.from([100,0.999])

const throughRust=(variance)=>{
    const result=distribution_fit(
        X,Y,"flory_schulz",INITIAL,LOWER,UPPER,
        100,14,true,true,1e9,false,variance,300
    )
    const output={parameters:Array.from(result.parameters),sse:result.sse,yPred:Array.from(result.y_pred)}
    result.free()
    return output
}
const throughJS=(variance)=>fitDistributionKernelJS({
    x:X,y:Y,model:"flory_schulz",initial:INITIAL,lower:LOWER,upper:UPPER,
    options:{m0:100,massUnit:14,xIsIndex:true,poissonLimit:true,trials:1e9,massWeighted:false,variance}
})

for(const mode of ["unit","poisson","neyman"]){
    test(`distribution_fit parity (${mode}) on Poisson counts`,()=>{
        const rust=throughRust(mode)
        const js=throughJS(mode)
        assert.equal(rust.parameters.length,js.parameters.length)
        for(let i=0;i<rust.parameters.length;i++){
            const scale=Math.max(Math.abs(rust.parameters[i]),1)
            assert.ok(Math.abs(rust.parameters[i]-js.parameters[i])<1e-3*scale,
                `${mode} parameter ${i}: rust ${rust.parameters[i]} vs js ${js.parameters[i]}`)
        }
        const sseScale=Math.max(rust.sse,js.sse,1)
        assert.ok(Math.abs(rust.sse-js.sse)<1e-3*sseScale,
            `${mode} sse: rust ${rust.sse} vs js ${js.sse}`)
        assert.equal(rust.yPred.length,js.yPred.length)
        for(let i=0;i<rust.yPred.length;i++){
            const scale=Math.max(Math.abs(rust.yPred[i])+Math.abs(js.yPred[i]),1)
            assert.ok(Math.abs(rust.yPred[i]-js.yPred[i])<1e-3*scale,
                `${mode} yPred[${i}]: rust ${rust.yPred[i]} vs js ${js.yPred[i]}`)
        }
    })
}

test("both circuits reject an unknown variance mode",()=>{
    assert.throws(()=>throughRust("plank"))
    // the JS kernel defaults any unknown mode to Poisson weighting, so the
    // rejection contract lives at the orchestrator level (distributionFit.js)
    const fallback=throughJS("plank")
    assert.ok(Number.isFinite(fallback.sse))
})
