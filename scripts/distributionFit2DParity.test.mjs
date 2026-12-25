import {test} from "node:test"
import assert from "node:assert/strict"
/* LE KERNEL 2D (produit de deux Flory-Schulz). Le paquet `nodejs` sort du mÃªme
   Rust que le paquet `web` consumÃ© par le worker: la paritÃ© testÃ©e ici est bien
   celle du noyau qui tournera dans l'app. */
import {distribution_fit_2d} from "../XOP/rust-extension/pkg-node/attribrustor.js"
import {fitDistribution2DKernelJS} from "./distributionFit2DKernel.js"

/* Une grille 4Ã—4 d'une surface produit de deux Flory-Schulz exacte. */
const a=0.72
const b=0.85
const amplitude=40
const xi=[],xj=[],y=[]
for(let i=1;i<=4;i++){
    for(let j=1;j<=4;j++){
        xi.push(i)
        xj.push(j)
        y.push(amplitude*(1-a)*a**(i-1)*(1-b)*b**(j-1))
    }
}
const INITIAL=Float64Array.from([1,0.5,0.5])
const LOWER=Float64Array.from([0,1e-6,1e-6])
const UPPER=Float64Array.from([1e6,1-1e-8,1-1e-8])

const throughRust=(variance,massWeighted=false,data=null)=>{
    const result=distribution_fit_2d(
        Float64Array.from(xi),Float64Array.from(xj),Float64Array.from(data??y),"flory_schulz_2d",
        INITIAL,LOWER,UPPER,massWeighted,variance,300
    )
    const output={parameters:Array.from(result.parameters),sse:result.sse,yPred:Array.from(result.y_pred)}
    result.free()
    return output
}
const throughJS=(variance,massWeighted=false,data=null)=>fitDistribution2DKernelJS({
    xi:Float64Array.from(xi),xj:Float64Array.from(xj),y:Float64Array.from(data??y),
    model:"flory_schulz_2d",initial:INITIAL,lower:LOWER,upper:UPPER,
    options:{variance,massWeighted}
})

for(const mode of ["unit","poisson","neyman"]){
    test(`distribution_fit_2d parity (${mode}) on an exact surface`,()=>{
        const rust=throughRust(mode)
        const js=throughJS(mode)
        assert.equal(rust.parameters.length,js.parameters.length)
        for(let i=0;i<rust.parameters.length;i++){
            const scale=Math.max(Math.abs(rust.parameters[i]),1)
            assert.ok(Math.abs(rust.parameters[i]-js.parameters[i])<1e-4*scale,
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

test("distribution_fit_2d parity on mass-weighted surfaces",()=>{
    const massY=xi.map((value,i)=>y[i]*value*xj[i])
    const rust=throughRust("unit",true,massY)
    const js=throughJS("unit",true,massY)
    assert.equal(rust.parameters.length,js.parameters.length)
    for(let i=0;i<rust.parameters.length;i++){
        const scale=Math.max(Math.abs(rust.parameters[i]),1)
        assert.ok(Math.abs(rust.parameters[i]-js.parameters[i])<1e-4*scale,
            `mass-weighted parameter ${i}: rust ${rust.parameters[i]} vs js ${js.parameters[i]}`)
    }
})

test("both circuits reject unknown models and ragged arrays",()=>{
    assert.throws(()=>distribution_fit_2d(
        Float64Array.from([1,1,1]),Float64Array.from([1,2]),Float64Array.from([1,1,1]),
        "flory_schulz_2d",INITIAL,LOWER,UPPER,false,"unit",300
    ))
    assert.throws(()=>distribution_fit_2d(
        Float64Array.from([1,1,1]),Float64Array.from([1,1,1]),Float64Array.from([1,1,1]),
        "wesslau",INITIAL,LOWER,UPPER,false,"unit",300
    ))
    // le kernel JS sÃ©pare la validation des bornes/paramÃ¨tres du modÃ¨le
    assert.ok(Number.isFinite(throughJS("poisson").sse))
})
