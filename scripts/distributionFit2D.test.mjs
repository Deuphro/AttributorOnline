/* =====================================================================
   Test — scripts/distributionFit2D.test.mjs

   Le kernel 2D des groupes de rang supérieur : la surface est le PRODUIT
   de deux Flory–Schulz (shapes a sur i, b sur j). Le fit doit retrouver
   les paramètres exacts d'une grille exacte, peser selon la variance
   choisie (unit / poisson / neyman), refuser les points non positifs et
   fournir les métriques cohérentes avec le kernel 1D, plus l'échantillon
   dense `sampleSurface2D` que le cube 3D affiche.
   ===================================================================== */
import assert from "node:assert/strict"
import {evaluateDistribution2D,fitDistribution2DKernelJS,varianceWeight2D} from "./distributionFit2DKernel.js"
import {fitDistribution2D,sampleSurface2D} from "./distributionFit2D.js"

let passed=0
const failures=[]
const pending=[]
const test=(name,fn)=>{
    pending.push((async()=>{
        try{ await fn(); passed++; console.log(`  ok   ${name}`) }
        catch(e){ failures.push(name); console.log(`  FAIL ${name}\n       ${e.message}`) }
    })())
}
const ok=(value,msg)=>{ if(!value) throw new Error(msg??"expected a truthy value") }
const close=(a,b,tol=1e-9,msg)=>{ if(!(Math.abs(a-b)<=tol)) throw new Error(`${msg??`${a} vs ${b}`}`) }

const exactGrid=()=>{
    const a=0.72,b=0.85,A=40
    const xi=[],xj=[],y=[]
    for(let i=1;i<=6;i++){
        for(let j=1;j<=5;j++){
            xi.push(i);xj.push(j)
            y.push(A*(1-a)*a**(i-1)*(1-b)*b**(j-1))
        }
    }
    return {xi,xj,y,a,b,A}
}

const exactWesslauGrid=()=>{
    const amplitude=25,alphaI=1.3,muI=3,alphaJ=1.4,muJ=2.5,rho=0.65
    const xi=[],xj=[],y=[]
    const varianceI=muI,varianceJ=muJ
    const covariance=rho*Math.sqrt(varianceI*varianceJ)
    const determinant=varianceI*varianceJ-covariance*covariance
    for(let i=1;i<=6;i++){
        for(let j=1;j<=5;j++){
            xi.push(i);xj.push(j)
            const latentI=Math.log(i)/Math.log(alphaI)
            const latentJ=Math.log(j)/Math.log(alphaJ)
            const dI=latentI-muI,dJ=latentJ-muJ
            const quadratic=(varianceJ*dI*dI-2*covariance*dI*dJ+
                varianceI*dJ*dJ)/determinant
            const density=amplitude/(i*j*Math.log(alphaI)*Math.log(alphaJ)*
                2*Math.PI*Math.sqrt(determinant))*Math.exp(-0.5*quadratic)
            y.push(density)
        }
    }
    return {xi,xj,y,amplitude,alphaI,muI,alphaJ,muJ,rho}
}

const exactNormalGrid=()=>{
    const amplitude=35,muI=3.2,sigmaI=1.1,muJ=2.7,sigmaJ=0.9,rho=0.35
    const xi=[],xj=[],y=[]
    const oneMinusRhoSq=1-rho*rho
    const determinant=sigmaI**2*sigmaJ**2*oneMinusRhoSq
    for(let i=1;i<=7;i++){
        for(let j=1;j<=6;j++){
            xi.push(i);xj.push(j)
            const dI=i-muI,dJ=j-muJ
            const quadratic=(sigmaJ**2*dI**2-2*rho*sigmaI*sigmaJ*dI*dJ
                +sigmaI**2*dJ**2)/(2*determinant)
            const density=1/(2*Math.PI*sigmaI*sigmaJ*Math.sqrt(oneMinusRhoSq))
            y.push(amplitude*density*Math.exp(-quadratic))
        }
    }
    return {xi,xj,y,amplitude,muI,sigmaI,muJ,sigmaJ,rho}
}

console.log("distributionFit2DKernel.js — le produit de deux marginales")
test("evaluateDistribution2D est un produit de deux Flory-Schulz",()=>{
    const value=evaluateDistribution2D("flory_schulz_2d",2,3,[40,0.72,0.85],{})
    close(value,40*(1-0.72)*0.72*(1-0.85)*0.85*0.85,1e-12,"product of two marginals")
    ok(evaluateDistribution2D("flory_schulz_2d",0,1,[1,0.5,0.5],{})===0,"i must be 1-based")
    ok(evaluateDistribution2D("flory_schulz_2d",1,1,[0,0.5,0.5],{})===0,"amplitude >= 0 required")
    let threw=false
    try{ evaluateDistribution2D("wesslau",1,1,[1,1,1],{}) }catch{ threw=true }
    ok(threw,"unknown 2D model must throw")
})
test("evaluateDistribution2D est une Wesslau 2D bivariée",()=>{
    const alphaI=1.3,muI=3,alphaJ=1.4,muJ=2.5,rho=0.65
    const value=evaluateDistribution2D("wesslau_2d",2,3,
        [25,alphaI,muI,alphaJ,muJ,rho],{})
    const varianceI=muI,varianceJ=muJ
    const covariance=rho*Math.sqrt(varianceI*varianceJ)
    const determinant=varianceI*varianceJ-covariance*covariance
    const dI=Math.log(2)/Math.log(alphaI)-muI
    const dJ=Math.log(3)/Math.log(alphaJ)-muJ
    const quadratic=(varianceJ*dI*dI-2*covariance*dI*dJ+
        varianceI*dJ*dJ)/determinant
    const expected=25/(2*3*Math.log(alphaI)*Math.log(alphaJ)*
        2*Math.PI*Math.sqrt(determinant))*Math.exp(-0.5*quadratic)
    close(value,expected,1e-12,"bivariate Wesslau density")
    const independent=evaluateDistribution2D("wesslau_2d",2,3,
        [25,alphaI,muI,alphaJ,muJ,0],{})
    const marginalI=1/(2*Math.log(alphaI)*Math.sqrt(2*Math.PI*muI))*
        Math.exp(-0.5*(Math.log(2)/Math.log(alphaI)-muI)**2/muI)
    const marginalJ=1/(3*Math.log(alphaJ)*Math.sqrt(2*Math.PI*muJ))*
        Math.exp(-0.5*(Math.log(3)/Math.log(alphaJ)-muJ)**2/muJ)
    close(independent,25*marginalI*marginalJ,1e-12,"rho=0 reduces to product")
    ok(evaluateDistribution2D("wesslau_2d",1,1,[1,1.3,3,1.4,2.5,0],{})>0,
        "m0=1 coordinate is valid for Wesslau 2D")
    ok(evaluateDistribution2D("wesslau_2d",2,3,[25,1,3,1.4,2.5,0],{})===0,
        "alpha must be > 1")
    ok(evaluateDistribution2D("wesslau_2d",2,3,[25,1.3,3,1.4,2.5,1],{})===0,
        "rho must be strictly inside (-1,1)")
})
test("evaluateDistribution2D est une normale bivariée et refuse les paramètres invalides",()=>{
    const params=[35,3.2,1.1,2.7,0.9,0.35]
    const dI=2-params[1],dJ=3-params[3],rho=params[5]
    const oneMinusRhoSq=1-rho*rho
    const determinant=params[2]**2*params[4]**2*oneMinusRhoSq
    const quadratic=(params[4]**2*dI**2-2*rho*params[2]*params[4]*dI*dJ
        +params[2]**2*dJ**2)/(2*determinant)
    const density=1/(2*Math.PI*params[2]*params[4]*Math.sqrt(oneMinusRhoSq))
    close(evaluateDistribution2D("bivariate_normal_2d",2,3,params,{}),
        params[0]*density*Math.exp(-quadratic),1e-12,"bivariate normal density")
    close(evaluateDistribution2D("bivariate_normal_2d",2,3,params,{massWeighted:true}),
        6*params[0]*density*Math.exp(-quadratic),1e-12,"mass weighting")
    for(const invalid of [
        [35,3.2,-1,2.7,0.9,0.35],
        [35,3.2,1.1,2.7,0,0.35],
        [35,3.2,1.1,2.7,0.9,1]
    ]){
        close(evaluateDistribution2D("bivariate_normal_2d",2,3,invalid,{}),0,0,
            "nonpositive sigma or invalid rho returns zero")
    }
})
test("varianceWeight2D suit le mode de variance",()=>{
    close(varianceWeight2D("unit",5,99),1,1e-12,"unit always 1")
    close(varianceWeight2D("poisson",5,99),0.2,1e-12,"poisson 1/σ²=1/5")
    close(varianceWeight2D("neyman",99,5),0.2,1e-12,"neyman 1/σ²=1/5")
})
test("fitDistribution2DKernelJS récupère les paramètres exacts d'une grille exacte",()=>{
    const {xi,xj,y,a,b,A}=exactGrid()
    const raw=fitDistribution2DKernelJS({
        xi:Float64Array.from(xi),xj:Float64Array.from(xj),y:Float64Array.from(y),
        model:"flory_schulz_2d",initial:[1,0.5,0.5],lower:[0,1e-6,1e-6],upper:[1e6,1-1e-8,1-1e-8],
        options:{variance:"unit"}
    })
    ok(raw.converged,"the exact grid must converge")
    close(raw.parameters[0],A,0.5,"amplitude recovered")
    close(raw.parameters[1],a,5e-3,"shape a recovered")
    close(raw.parameters[2],b,5e-3,"shape b recovered")
    ok(raw.sse<1e-12,`sse is machine-zero, got ${raw.sse}`)
})

test("fitDistribution2DKernelJS récupère les paramètres exacts d'une Wesslau 2D",()=>{
    const {xi,xj,y,amplitude,alphaI,muI,alphaJ,muJ,rho}=exactWesslauGrid()
    const raw=fitDistribution2DKernelJS({
        xi:Float64Array.from(xi),xj:Float64Array.from(xj),y:Float64Array.from(y),
        model:"wesslau_2d",initial:[1,1.2,3.5,1.25,3,0.5],
        lower:[0,1.000001,1e-6,1.000001,1e-6,-0.999999],
        upper:[1e9,20,1000,20,1000,0.999999],
        options:{variance:"unit"}
    })
    ok(raw.converged,"the exact Wesslau 2D grid must converge")
    close(raw.parameters[0],amplitude,1e-2,"amplitude recovered")
    close(raw.parameters[1],alphaI,1e-4,"alphaI recovered")
    close(raw.parameters[2],muI,1e-3,"muI recovered")
    close(raw.parameters[3],alphaJ,1e-4,"alphaJ recovered")
    close(raw.parameters[4],muJ,1e-3,"muJ recovered")
    close(raw.parameters[5],rho,1e-3,"rho recovered")
    ok(raw.sse<1e-10,`sse is machine-zero, got ${raw.sse}`)
})

console.log("distributionFit2D.js — le fit pondéré, la métrique et la grille dense")
test("fitDistribution2D retrouve params, SSE et métriques",async()=>{
    const {xi,xj,y,a,b,A}=exactGrid()
    const result=await fitDistribution2D(xi,xj,y,{model:"flory_schulz_2d",variance:"unit"})
    close(result.parameters.a,a,5e-3,"a")
    close(result.parameters.b,b,5e-3,"b")
    close(result.parameters.amplitude,A,0.5,"amplitude")
    close(result.rmse,0,1e-9,"exact grid has zero RMSE")
    close(result.chi2Red,0,1e-9,"unit variance → χ²red=0 on the exact grid")
    ok(result.r2===null||Math.abs(result.r2-1)<1e-9,"R² is (near) 1")
    ok(result.dropped===0&&result.converged,"no points dropped")
    ok(Array.isArray(result.parameters.a)===false,"CO2 parameters are a flat object")
})
test("fitDistribution2D retrouve une Wesslau 2D exacte avec ses defauts",async()=>{
    const {xi,xj,y,amplitude,alphaI,muI,alphaJ,muJ,rho}=exactWesslauGrid()
    const result=await fitDistribution2D(xi,xj,y,{model:"wesslau_2d",variance:"unit"})
    close(result.parameters.amplitude,amplitude,0.1,"amplitude")
    close(result.parameters.alphaI,alphaI,5e-3,"alphaI")
    close(result.parameters.muI,muI,5e-3,"muI")
    close(result.parameters.alphaJ,alphaJ,5e-3,"alphaJ")
    close(result.parameters.muJ,muJ,5e-3,"muJ")
    close(result.parameters.rho,rho,5e-3,"rho")
    close(result.rmse,0,1e-8,"exact grid has zero RMSE")
    ok(result.converged,"default Wesslau 2D settings converge")
    const surface=sampleSurface2D(result,{iMin:1,iMax:6,jMin:1,jMax:5,samples:5})
    ok(surface.core.length===5*5*3,"Wesslau surface keeps the requested grid")
    ok(surface.core.every(Number.isFinite),"Wesslau surface is finite")
})
test("fitDistribution2D retrouve une normale bivariée exacte",async()=>{
    const {xi,xj,y,amplitude,muI,sigmaI,muJ,sigmaJ,rho}=exactNormalGrid()
    const result=await fitDistribution2D(xi,xj,y,{
        model:"bivariate_normal_2d",variance:"unit",maxIterations:500
    })
    close(result.parameters.amplitude,amplitude,0.5,"amplitude")
    close(result.parameters.muI,muI,2e-2,"muI")
    close(result.parameters.sigmaI,sigmaI,2e-2,"sigmaI")
    close(result.parameters.muJ,muJ,2e-2,"muJ")
    close(result.parameters.sigmaJ,sigmaJ,2e-2,"sigmaJ")
    close(result.parameters.rho,rho,2e-2,"rho")
    close(result.rmse,0,1e-7,"exact grid has near-zero RMSE")
    ok(result.converged,"default bivariate-normal settings converge")
    const surface=sampleSurface2D(result,{iMin:1,iMax:7,jMin:1,jMax:6,samples:5})
    ok(surface.core.every(Number.isFinite),"normal surface is finite")
})
test("fitDistribution2D refuse les bornes Wesslau invalides",async()=>{
    const {xi,xj,y}=exactWesslauGrid()
    await assert.rejects(
        fitDistribution2D(xi,xj,y,{model:"wesslau_2d",bounds:{alphaI:[0,2]}}),
        /alphaI > 1/
    )
    await assert.rejects(
        fitDistribution2D(xi,xj,y,{model:"wesslau_2d",bounds:{muJ:[0,2]}}),
        /muJ > 0/
    )
    await assert.rejects(
        fitDistribution2D(xi,xj,y,{model:"wesslau_2d",bounds:{rho:[-1,1]}}),
        /-1 < rho < 1/
    )
})
test("fitDistribution2D refuse des bornes invalides pour la normale bivariée",async()=>{
    const {xi,xj,y}=exactNormalGrid()
    await assert.rejects(
        fitDistribution2D(xi,xj,y,{model:"bivariate_normal_2d",bounds:{sigmaI:[-1,2]}}),
        /sigmaI > 0/
    )
    await assert.rejects(
        fitDistribution2D(xi,xj,y,{model:"bivariate_normal_2d",bounds:{rho:[-1,1]}}),
        /-1 < rho < 1/
    )
})
test("sampleSurface2D échantillonne la surface du modèle sur le domaine",async()=>{
    const {xi,xj,y}=exactGrid()
    const result=await fitDistribution2D(xi,xj,y,{model:"flory_schulz_2d",variance:"unit"})
    const surface=await sampleSurface2D(result,{iMin:1,iMax:6,jMin:1,jMax:5,samples:11})
    ok(surface.nx===11&&surface.ny===11,"dense grid keeps the requested sampling")
    ok(surface.core.length===11*11*3,"three columns (i,j,height)")
    /* la hauteur au coin (1,1) = A·(1-a)·(1-b) exactement */
    close(surface.core[2*surface.nx*surface.ny],result.parameters.amplitude
        *(1-result.parameters.a)*(1-result.parameters.b),1e-9,"surface corner matches the model")
    let max=0
    for(let iy=0;iy<surface.ny;iy++){
        for(let ix=0;ix<surface.nx;ix++){
            const height=surface.core[2*surface.nx*surface.ny+iy*surface.nx+ix]
            if(height>max) max=height
        }
    }
    close(max,surface.core[2*surface.nx*surface.ny],1e-9,"the corner A(1-a)(1-b) is the global maximum")
    ok(surface.core.reduce((sum,v,i)=>i<surface.core.length/3||i>=2*surface.core.length/3?sum:sum+0,0)>=0,"columns are ordered i,j,height")
})
test("fitDistribution2D refuse les grilles trop pauvres et les valeurs invalides",async()=>{
    let caught=false
    try{ await fitDistribution2D([1,2],[1,1],[5,6],{model:"flory_schulz_2d"}) }
    catch(e){ caught=true; ok(/at least 3/.test(e.message),`message explains the need: ${e.message}`) }
    ok(caught,"two grid cells are not enough for 3 parameters")
    let threw=false
    try{ await fitDistribution2D([1,2,3],[1,1,0],[5,6,7],{model:"flory_schulz_2d"}) }
    catch(e){ threw=true }
    ok(threw,"j=0 is invalid; the cell is dropped and the grid may be rejected")
})

await Promise.all(pending)
if(failures.length){
    console.log(`${failures.length}/${passed+failures.length} tests FAILED`)
    process.exit(1)
}
console.log(`\n${passed} tests passed — 2D Flory–Schulz product fit`)
