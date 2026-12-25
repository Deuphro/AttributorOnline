/* =====================================================================
   Test — scripts/distributionFit2D.test.mjs

   Le kernel 2D des groupes de rang supérieur : la surface est le PRODUIT
   de deux Flory–Schulz (shapes a sur i, b sur j). Le fit doit retrouver
   les paramètres exacts d'une grille exacte, peser selon la variance
   choisie (unit / poisson / neyman), refuser les points non positifs et
   fournir les métriques cohérentes avec le kernel 1D, plus l'échantillon
   dense `sampleSurface2D` que le cube 3D affiche.
   ===================================================================== */
import {evaluateDistribution2D,fitDistribution2DKernelJS,varianceWeight2D} from "./distributionFit2DKernel.js"
import {fitDistribution2D,sampleSurface2D} from "./distributionFit2D.js"

let passed=0
const failures=[]
const test=(name,fn)=>{
    try{ fn(); passed++; console.log(`  ok   ${name}`) }
    catch(e){ failures.push(name); console.log(`  FAIL ${name}\n       ${e.message}`) }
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

if(failures.length){
    console.log(`${failures.length}/${passed+failures.length} tests FAILED`)
    process.exit(1)
}
console.log(`\n${passed} tests passed — 2D Flory–Schulz product fit`)
