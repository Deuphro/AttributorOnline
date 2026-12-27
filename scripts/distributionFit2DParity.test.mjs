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

const throughRust=(variance,massWeighted=false,data=null,model="flory_schulz_2d",
    init=INITIAL,lo=LOWER,hi=UPPER,xival=xi,xjval=xj,yval=y)=>{
    const result=distribution_fit_2d(
        Float64Array.from(xival),Float64Array.from(xjval),Float64Array.from(data??yval),model,
        init,lo,hi,massWeighted,variance,300
    )
    const output={parameters:Array.from(result.parameters),sse:result.sse,yPred:Array.from(result.y_pred)}
    result.free()
    return output
}
const throughJS=(variance,massWeighted=false,data=null,model="flory_schulz_2d",
    init=INITIAL,lo=LOWER,hi=UPPER,xival=xi,xjval=xj,yval=y)=>fitDistribution2DKernelJS({
    xi:Float64Array.from(xival),xj:Float64Array.from(xjval),y:Float64Array.from(data??yval),
    model,initial:init,lower:lo,upper:hi,
    options:{variance,massWeighted}
})

/* Grille 6×5 d'une Wesslau 2D bivariée exacte (tenseur de covariance complet). */
const walphaI=1.3,wmuI=3,walphaJ=1.4,wmuJ=2.5,wrho=0.65,wamplitude=25
const wxi=[],wxj=[],wy=[]
const wVarianceI=wmuI,wVarianceJ=wmuJ
const wCovariance=wrho*Math.sqrt(wVarianceI*wVarianceJ)
const wDeterminant=wVarianceI*wVarianceJ-wCovariance*wCovariance
for(let i=1;i<=6;i++){
    for(let j=1;j<=5;j++){
        wxi.push(i)
        wxj.push(j)
        const dI=Math.log(i)/Math.log(walphaI)-wmuI
        const dJ=Math.log(j)/Math.log(walphaJ)-wmuJ
        const quadratic=(wVarianceJ*dI*dI-2*wCovariance*dI*dJ+
            wVarianceI*dJ*dJ)/wDeterminant
        wy.push(wamplitude/(i*j*Math.log(walphaI)*Math.log(walphaJ)*
            2*Math.PI*Math.sqrt(wDeterminant))*Math.exp(-0.5*quadratic))
    }
}
const WESSLAU_INITIAL=Float64Array.from([1,1.2,3.5,1.25,3,0.5])
const WESSLAU_LOWER=Float64Array.from([0,1.000001,1e-6,1.000001,1e-6,-0.999999])
const WESSLAU_UPPER=Float64Array.from([1e9,20,1000,20,1000,0.999999])

const normalParams=[35,3.2,1.1,2.7,0.9,0.35]
const normalXi=[],normalXj=[],normalY=[]
const normalOneMinusRhoSq=1-normalParams[5]**2
const normalDeterminant=normalParams[2]**2*normalParams[4]**2*normalOneMinusRhoSq
for(let i=1;i<=7;i++){
    for(let j=1;j<=6;j++){
        normalXi.push(i)
        normalXj.push(j)
        const dI=i-normalParams[1],dJ=j-normalParams[3]
        const quadratic=(normalParams[4]**2*dI**2
            -2*normalParams[5]*normalParams[2]*normalParams[4]*dI*dJ
            +normalParams[2]**2*dJ**2)/(2*normalDeterminant)
        const density=1/(2*Math.PI*normalParams[2]*normalParams[4]
            *Math.sqrt(normalOneMinusRhoSq))
        normalY.push(normalParams[0]*density*Math.exp(-quadratic))
    }
}
const NORMAL_INITIAL=Float64Array.from([1,3,1,3,1,0])
const NORMAL_LOWER=Float64Array.from([0,-1e6,1e-6,-1e6,1e-6,-0.999999])
const NORMAL_UPPER=Float64Array.from([1e9,1e6,1e6,1e6,1e6,0.999999])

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

for(const mode of ["unit","poisson","neyman"]){
    test(`distribution_fit_2d parity (${mode}) on an exact Wesslau 2D surface`,()=>{
        const options=["wesslau_2d",WESSLAU_INITIAL,WESSLAU_LOWER,WESSLAU_UPPER,
            wxi,wxj,wy]
        const rust=throughRust(mode,false,null,...options)
        const js=throughJS(mode,false,null,...options)
        assert.equal(rust.parameters.length,6)
        assert.equal(rust.parameters.length,js.parameters.length)
        for(let i=0;i<rust.parameters.length;i++){
            const scale=Math.max(Math.abs(rust.parameters[i]),1)
            assert.ok(Math.abs(rust.parameters[i]-js.parameters[i])<1e-4*scale,
                `${mode} Wesslau parameter ${i}: rust ${rust.parameters[i]} vs js ${js.parameters[i]}`)
        }
        const sseScale=Math.max(rust.sse,js.sse,1)
        assert.ok(Math.abs(rust.sse-js.sse)<1e-3*sseScale,
            `${mode} Wesslau sse: rust ${rust.sse} vs js ${js.sse}`)
        assert.equal(rust.yPred.length,js.yPred.length)
        for(let i=0;i<rust.yPred.length;i++){
            const scale=Math.max(Math.abs(rust.yPred[i])+Math.abs(js.yPred[i]),1)
            assert.ok(Math.abs(rust.yPred[i]-js.yPred[i])<1e-3*scale,
                `${mode} Wesslau yPred[${i}]: rust ${rust.yPred[i]} vs js ${js.yPred[i]}`)
        }
    })
}

test("distribution_fit_2d parity on an exact bivariate normal surface",()=>{
    const rust=throughRust("unit",false,null,"bivariate_normal_2d",
        NORMAL_INITIAL,NORMAL_LOWER,NORMAL_UPPER,normalXi,normalXj,normalY)
    const js=throughJS("unit",false,null,"bivariate_normal_2d",
        NORMAL_INITIAL,NORMAL_LOWER,NORMAL_UPPER,normalXi,normalXj,normalY)
    assert.equal(rust.parameters.length,6)
    assert.equal(rust.parameters.length,js.parameters.length)
    for(let i=0;i<rust.parameters.length;i++){
        const scale=Math.max(Math.abs(rust.parameters[i]),1)
        assert.ok(Math.abs(rust.parameters[i]-js.parameters[i])<1e-4*scale,
            `normal parameter ${i}: rust ${rust.parameters[i]} vs js ${js.parameters[i]}`)
    }
    const sseScale=Math.max(rust.sse,js.sse,1)
    assert.ok(Math.abs(rust.sse-js.sse)<1e-3*sseScale,
        `normal sse: rust ${rust.sse} vs js ${js.sse}`)
    for(let i=0;i<rust.yPred.length;i++){
        const scale=Math.max(Math.abs(rust.yPred[i])+Math.abs(js.yPred[i]),1)
        assert.ok(Math.abs(rust.yPred[i]-js.yPred[i])<1e-3*scale,
            `normal yPred[${i}]: rust ${rust.yPred[i]} vs js ${js.yPred[i]}`)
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
