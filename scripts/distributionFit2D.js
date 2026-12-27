import {computePool} from "./workerPool.js"
import {evaluateDistribution2D} from "./distributionFit2DKernel.js"

/* Paramètres par modèle 2D. Le nom contient la convention (indices i,j
   1-based) : Flory–Schulz est le produit de deux shapes (a sur i, b sur j) ;
   Wesslau 2D est la log-normale bivariée de Wesslau (alpha/mu par coordonnée
   et corrélation rho du tenseur de covariance latent). */
// Parameter names for each supported 2‑D model. We add a true bivariate normal
// (`bivariate_normal_2d`) alongside the existing Flory–Schulz product and the
// Wesslau log‑normal. The order matches the vector expected by the kernel.
const MODEL_PARAMETER_NAMES_2D={
    flory_schulz_2d:["amplitude","a","b"],
    wesslau_2d:["amplitude","alphaI","muI","alphaJ","muJ","rho"],
    bivariate_normal_2d:["amplitude","muI","sigmaI","muJ","sigmaJ","rho"]
}
const VARIANCE_MODES_2D=["unit","poisson","neyman"]

const asFloat64=(values,name)=>{
    if(!(values instanceof Float64Array)&&!Array.isArray(values)){
        throw new TypeError(`${name} must be a Float64Array or number array`)
    }
    return Float64Array.from(values,value=>Number(value))
}

/* Estimation grossière mais stable des deux shapes par projection marginale :
   en sommant sur l'autre axe, chaque ligne de la grille redevient un profil 1D
   dont la décroissance binaire p(k+1)/p(k) vaut a. On moyenne les ratios des
   bins non vides et on garde le tout borné — le LM part de là. */
function estimateMarginalShape(values,indices){
    const totalByIndex=new Map()
    for(let k=0;k<indices.length;k++){
        const index=indices[k]
        const y=values[k]
        if(!Number.isFinite(y)||y<=0) continue
        totalByIndex.set(index,(totalByIndex.get(index)??0)+y)
    }
    const points=[...totalByIndex.entries()]
        .map(([index,sum])=>({index,sum}))
        .sort((left,right)=>left.index-right.index)
        .filter(entry=>Number.isFinite(entry.sum)&&entry.sum>0)
    let numerator=0
    let denominator=0
    for(let k=0;k+1<points.length;k++){
        const current=points[k].sum
        const next=points[k+1].sum
        if(current<=0) continue
        const ratio=next/current
        if(!(ratio>0&&ratio<1)) continue
        numerator+=ratio
        denominator+=1
    }
    const ratio=denominator?numerator/denominator:null
    if(ratio===null||!(ratio>0.05&&ratio<0.95)) return 0.5
    return ratio
}

/* Estimation des moments d'une log-normale de Wesslau sur un axe : le latent
   z = ln(coord)/ln(alpha) suit N(mu, mu) en limite de Poisson. On estime donc
   alpha = exp(Var(ln coord)/E[ln coord]) et mu = E[ln coord]^2/Var(ln coord)
   en pondérant par l'intensité observée ; le LM affine ensuite. */
function estimateWesslauMarginal(coords,values){
    let weight=0
    let sumT=0
    for(let k=0;k<coords.length;k++){
        const coord=coords[k]
        const y=values[k]
        if(!(coord>0)||!Number.isFinite(coord)||!(y>0)||!Number.isFinite(y)) continue
        weight+=y
        sumT+=y*Math.log(coord)
    }
    if(!(weight>0)) return {alpha:1.08,mu:0.1}
    const meanT=sumT/weight
    let varianceT=0
    for(let k=0;k<coords.length;k++){
        const coord=coords[k]
        const y=values[k]
        if(!(coord>0)||!Number.isFinite(coord)||!(y>0)||!Number.isFinite(y)) continue
        varianceT+=y*(Math.log(coord)-meanT)**2
    }
    varianceT/=weight
    if(!(meanT>0)||!(varianceT>0)||!Number.isFinite(varianceT)){
        return {alpha:1.08,mu:Math.max(0.1,meanT/Math.log(1.08))}
    }
    let alpha=Math.exp(varianceT/meanT)
    let mu=meanT*meanT/varianceT
    if(!Number.isFinite(alpha)||!(alpha>1)) alpha=1.08
    if(!Number.isFinite(mu)||!(mu>0)) mu=0.1
    alpha=Math.max(1.001,Math.min(10,alpha))
    mu=Math.max(0.1,Math.min(1e4,mu))
    return {alpha,mu}
}

/* Corrélation empirique des résidus latents (z_i - mu_i, z_j - mu_j),
   pondérée par l'intensité : point de départ du tenseur de covariance. */
function estimateWesslauCorrelation(xi,xj,y,alphaI,muI,alphaJ,muJ){
    const logAlphaI=Math.log(alphaI)
    const logAlphaJ=Math.log(alphaJ)
    let weight=0
    let sumII=0
    let sumJJ=0
    let sumIJ=0
    for(let k=0;k<xi.length;k++){
        const i=xi[k]
        const j=xj[k]
        const value=y[k]
        if(!(i>0)||!(j>0)||!(value>0)||!Number.isFinite(i)||!Number.isFinite(j)
            ||!Number.isFinite(value)) continue
        const dI=Math.log(i)/logAlphaI-muI
        const dJ=Math.log(j)/logAlphaJ-muJ
        weight+=value
        sumII+=value*dI*dI
        sumJJ+=value*dJ*dJ
        sumIJ+=value*dI*dJ
    }
    if(!(weight>0)||!(sumII>0)||!(sumJJ>0)) return 0
    const rho=sumIJ/Math.sqrt(sumII*sumJJ)
    if(!Number.isFinite(rho)) return 0
    return Math.max(-0.9,Math.min(0.9,rho))
}

/* Estimate mu and sigma for a (weighted) univariate normal distribution.
   `coords` are the index values, `values` the intensities. */
function estimateNormalParams(coords, values) {
    let weight = 0, sum = 0, sumSq = 0;
    for (let k = 0; k < coords.length; k++) {
        const c = coords[k];
        const v = values[k];
        if (!(c > 0) || !Number.isFinite(c) || !(v > 0) || !Number.isFinite(v)) continue;
        weight += v;
        sum += v * c;
        sumSq += v * c * c;
    }
    if (!(weight > 0)) return { mu: 1, sigma: 1 };
    const mu = sum / weight;
    const variance = Math.max(0, sumSq / weight - mu * mu);
    const sigma = Math.sqrt(variance) || 1;
    return { mu, sigma };
}

/* Estimate the correlation rho between two axes for a bivariate normal.
   Weighted by intensity `y`. */
function estimateNormalCorrelation(xi, xj, y, muI, sigmaI, muJ, sigmaJ) {
    let weight = 0, cov = 0;
    for (let k = 0; k < xi.length; k++) {
        const i = xi[k];
        const j = xj[k];
        const v = y[k];
        if (!(i > 0) || !(j > 0) || !(v > 0) ||
            !Number.isFinite(i) || !Number.isFinite(j) || !Number.isFinite(v)) continue;
        const di = i - muI;
        const dj = j - muJ;
        weight += v;
        cov += v * di * dj;
    }
    if (!(weight > 0) || !(sigmaI > 0) || !(sigmaJ > 0)) return 0;
    const rho = cov / (weight * sigmaI * sigmaJ);
    return Math.max(-0.9, Math.min(0.9, rho));
}

function fit2DSettings(model,xi,xj,y,options){
    const variance=options.variance??"poisson"
    if(!VARIANCE_MODES_2D.includes(variance)){
        throw new RangeError(`variance must be one of ${VARIANCE_MODES_2D.join(", ")}`)
    }
    const names=MODEL_PARAMETER_NAMES_2D[model]
    const maxY=Math.max(...y,1)
    let initial
    let lower
    let upper
    if(model==="wesslau_2d"){
        const estimateI=estimateWesslauMarginal(xi,y);
        const estimateJ=estimateWesslauMarginal(xj,y);
        const alphaI=estimateI.alpha;
        const muI=estimateI.mu;
        const alphaJ=estimateJ.alpha;
        const muJ=estimateJ.mu;
        const rho=estimateWesslauCorrelation(xi,xj,y,alphaI,muI,alphaJ,muJ);
        let maxDensity=0;
        for(let k=0;k<xi.length;k++){
            const density=evaluateDistribution2D("wesslau_2d",xi[k],xj[k],
                [1,alphaI,muI,alphaJ,muJ,rho],{});
            if(density>maxDensity) maxDensity=density;
        }
        const amplitudeInitial=maxDensity>0?maxY/maxDensity:maxY;
        initial=[amplitudeInitial,alphaI,muI,alphaJ,muJ,rho];
        lower=[0,1.000001,1e-6,1.000001,1e-6,-0.999999];
        upper=[Math.max(maxY*1e12+1,amplitudeInitial*20),20,
            Math.max(muI*20,100),20,Math.max(muJ*20,100),0.999999];
    } else if(model === "bivariate_normal_2d") {
        // Estimate parameters for a weighted bivariate normal.
        const estI = estimateNormalParams(xi, y);
        const estJ = estimateNormalParams(xj, y);
        const rho = estimateNormalCorrelation(xi, xj, y,
                                              estI.mu, estI.sigma, estJ.mu, estJ.sigma);
        // Compute a rough amplitude using the peak of the normal density.
        const maxDensity = 1/(2*Math.PI*estI.sigma*estJ.sigma*
                              Math.sqrt(1-rho*rho));
        const amplitudeInitial = maxDensity > 0 ? maxY / maxDensity : maxY;
        initial = [amplitudeInitial, estI.mu, Math.max(estI.sigma,1e-6),
                   estJ.mu, Math.max(estJ.sigma,1e-6), rho];
        lower = [0,
                 -1e6, 1e-6,
                 -1e6, 1e-6,
                 -0.999999];
        upper = [Math.max(maxY*1e12+1, amplitudeInitial*20),
                 1e6, 1e6,
                 1e6, 1e6,
                 0.999999];
    } else {
        const amplitudeInitial=maxY
        const aInitial=estimateMarginalShape(y,xi)
        const bInitial=estimateMarginalShape(y,xj)
        initial=[amplitudeInitial,aInitial,bInitial]
        lower=[0,1e-6,1e-6]
        upper=[maxY*1e6+1,1-1e-8,1-1e-8]
    }
    initial=options.p0??options.initial??initial
    if(initial.length!==names.length){
        throw new RangeError(`${model} expects ${names.length} parameters (${names.join(", ")})`)
    }
    const lowerResolved=names.map((name,index)=>
        Number(options.bounds?.[name]?.[0]??lower[index]))
    const upperResolved=names.map((name,index)=>
        Number(options.bounds?.[name]?.[1]??upper[index]))
    return {
        initial:Array.from(initial,Number),
        lower:lowerResolved,
        upper:upperResolved,
        variance
    }
}

/* Échantillonne la surface prédite sur une grille dense rectangulaire. Le
   nœud lui demande la carte (i,j) → intensité attendue entre les min et max
   observés, avec `samples` par axe — c'est elle que le tapis 3D affiche. */
export function sampleSurface2D(result,{iMin,iMax,jMin,jMax,samples=20}={}){
    const nx=samples>1?Math.round(samples):1
    const ny=nx
    const count=nx*ny
    const core=new Float64Array(count*3)
    const m0=Number(result?.m0??0)
    const massUnit=Number(result?.massUnit??1)
    const options={...result?.options??{}}
    const model=result?.model??"flory_schulz_2d"
    for(let iy=0;iy<ny;iy++){
        const j=jMin+(jMax-jMin)*(ny>1?iy/(ny-1):0)
        for(let ix=0;ix<nx;ix++){
            const i=iMin+(iMax-iMin)*(nx>1?ix/(nx-1):0)
            const predicted=evaluateDistribution2D(model,i,j,result.parameterVector,options)
            const index=iy*nx+ix
            core[index]=i
            core[count+index]=j
            core[2*count+index]=predicted
        }
    }
    return {nx,ny,core,m0,massUnit}
}

export async function fitDistribution2D(xiValues,xjValues,yValues,{model,...options}={}){
    const parameterNames=MODEL_PARAMETER_NAMES_2D[model]
    if(!parameterNames) throw new TypeError(`Unknown 2D model "${model}"`)
    const xi=asFloat64(xiValues,"xi")
    const xj=asFloat64(xjValues,"xj")
    const yInput=asFloat64(yValues,"y")
    if(xi.length!==xj.length||xi.length!==yInput.length){
        throw new RangeError("xi, xj and y must have equal lengths")
    }
    const valid=[]
    for(let index=0;index<xi.length;index++){
        const i=xi[index]
        const j=xj[index]
        const y=yInput[index]
        if(Number.isFinite(i)&&Number.isFinite(j)&&i>=1&&j>=1
            &&Number.isFinite(y)&&y>=0){
            valid.push({i,j,y})
        }
    }
    const parameterCount=parameterNames.length
    if(valid.length<parameterCount){
        throw new RangeError(`${model} needs at least ${parameterCount} valid grid points`)
    }
    const xiSorted=Float64Array.from(valid,point=>point.i)
    const xjSorted=Float64Array.from(valid,point=>point.j)
    const yOriginal=Float64Array.from(valid,point=>point.y)
    const yScale=options.normalizeY===false?1:yOriginal.reduce((maximum,value)=>Math.max(maximum,value),0)||1
    const y=new Float64Array(valid.length)
    for(let index=0;index<valid.length;index++) y[index]=yOriginal[index]/yScale
    const settings=fit2DSettings(model,xiSorted,xjSorted,y,options)
    if(settings.lower[0]<0){
        throw new RangeError("amplitude must be bounded at or above zero")
    }
    if(model==="wesslau_2d"
        &&(settings.lower[1]<=1||settings.lower[2]<=0
            ||settings.lower[3]<=1||settings.lower[4]<=0
            ||settings.lower[5]<=-1||settings.upper[5]>=1)){
        throw new RangeError(
            "Wesslau 2D bounds require alphaI > 1, muI > 0, alphaJ > 1, muJ > 0 and -1 < rho < 1")
    }
    if(model==="bivariate_normal_2d"
        &&(settings.lower[2]<=0||settings.lower[4]<=0
            ||settings.lower[5]<=-1||settings.upper[5]>=1)){
        throw new RangeError(
            "Bivariate normal 2D bounds require sigmaI > 0, sigmaJ > 0 and -1 < rho < 1")
    }
    if(settings.lower.some((value,index)=>!Number.isFinite(value)||value>=settings.upper[index])
        ||settings.upper.some(value=>!Number.isFinite(value))
        ||settings.initial.some((value,index)=>!Number.isFinite(value)||value<settings.lower[index]
            ||value>settings.upper[index])){
        throw new RangeError("initial parameters and finite bounds must be ordered and compatible")
    }
    const kernelOptions={
        variance:settings.variance,
        massWeighted:options.distribution==="mass"||options.massWeighted===true
    }
    const raw=await computePool.run("distributionFit2D",{
        xi:xiSorted,xj:xjSorted,y,model,
        initial:settings.initial,lower:settings.lower,upper:settings.upper,
        options:kernelOptions,maxIterations:options.maxIterations??300
    })
    const predictions=Float64Array.from(raw.yPred,value=>value*yScale)
    const parameters=Array.from(raw.parameters,(value,index)=>index===0?value*yScale:value)
    const varianceMode=kernelOptions.variance
    let sse=0
    let chi2=0
    const mean=yOriginal.reduce((sum,value)=>sum+value,0)/yOriginal.length
    let totalVariance=0
    for(let index=0;index<yOriginal.length;index++){
        const residual=predictions[index]-yOriginal[index]
        sse+=residual*residual
        const variance=varianceMode==="neyman"?yOriginal[index]:varianceMode==="unit"?1:predictions[index]
        chi2+=residual*residual/Math.max(Number.isFinite(variance)?variance:0,1e-12)
        totalVariance+=(yOriginal[index]-mean)**2
    }
    const dof=yOriginal.length-parameterCount
    const chi2Red=dof>0?chi2/dof:null
    const pValue=dof>0?chiSquareSurvival2D(dof,chi2):null
    const likelihoodSse=Math.max(sse/yOriginal.length,Number.MIN_VALUE)
    const aic=yOriginal.length*Math.log(likelihoodSse)+2*parameterCount
    const aicc=dof>1?aic+(2*parameterCount*(parameterCount+1))/(dof-1):Infinity
    const bic=yOriginal.length*Math.log(likelihoodSse)+parameterCount*Math.log(yOriginal.length)
    const m0=Number(options.m0??options.M0??0)
    const massUnit=Number(options.massUnit??1)
    return {
        model,
        parameters:Object.fromEntries(parameterNames.map((name,index)=>[name,parameters[index]])),
        parameterVector:Float64Array.from(parameters),
        xi:xiSorted,xj:xjSorted,y:yOriginal,yPred:predictions,
        sse,rmse:Math.sqrt(sse/yOriginal.length),
        chi2,chi2Red,pValue,
        r2:totalVariance>0?1-sse/totalVariance:null,
        aic,aicc,bic,
        converged:raw.converged,iterations:raw.iterations,dropped:xi.length-valid.length,
        m0,massUnit,
        options:{...kernelOptions,normalizedY:yScale!==1}
    }
}

/* Le même survival χ² que le kernel 1D — dupliqué plutôt qu'importé pour que
   ce module n'ait aucune dépendance vers la granulométrie 1D. */
const GAMMA_EPSILON_2D=3e-14
const GAMMA_MAX_ITERATIONS_2D=200
const lnGamma2D=value=>{
    const coefficients=[
        676.5203681218851,-1259.1392167224028,771.3234287776531,
        -176.6150291621406,12.507343278686905,-0.13857109526572012,
        9.984369578019572e-6,1.5056327351493116e-7
    ]
    if(value<0.5){
        return Math.log(Math.PI)-Math.log(Math.sin(Math.PI*value))-lnGamma2D(1-value)
    }
    const shifted=value-1
    let sum=0.9999999999998099
    coefficients.forEach((coefficient,index)=>{sum+=coefficient/(shifted+index+1)})
    const t=shifted+7.5
    return 0.5*Math.log(2*Math.PI)+(shifted+0.5)*Math.log(t)-t+Math.log(sum)
}
function gammaSeries2D(a,x){
    if(x<=0) return 0
    let sum=1/a
    let term=1/a
    let ap=a
    for(let i=0;i<GAMMA_MAX_ITERATIONS_2D;i++){
        ap+=1
        term*=x/ap
        sum+=term
        if(Math.abs(term)<=Math.abs(sum)*GAMMA_EPSILON_2D) break
    }
    return sum*Math.exp(-x+a*Math.log(x)-lnGamma2D(a))
}
function gammaContinuedFraction2D(a,x){
    const tiny=1e-300
    let b=x+1-a
    let c=1/tiny
    let d=1/b
    let h=d
    for(let i=1;i<=GAMMA_MAX_ITERATIONS_2D;i++){
        const an=-i*(i-a)
        b+=2
        d=an*d+b
        if(Math.abs(d)<tiny) d=tiny
        c=b+an/c
        if(Math.abs(c)<tiny) c=tiny
        d=1/d
        const delta=d*c
        h*=delta
        if(Math.abs(delta-1)<=GAMMA_EPSILON_2D) break
    }
    return Math.exp(-x+a*Math.log(x)-lnGamma2D(a))*h
}
function chiSquareSurvival2D(dof,chi2){
    if(!Number.isFinite(dof)||dof<=0) return null
    if(!Number.isFinite(chi2)) return null
    if(chi2<=0) return 1
    const a=dof/2
    const x=chi2/2
    return x<a+1?1-gammaSeries2D(a,x):gammaContinuedFraction2D(a,x)
}

