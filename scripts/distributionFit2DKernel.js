/* =====================================================================
   distributionFit2DKernel.js — le kernel 2D des groupes de rang 2.

   Un groupe de rang 2 vit sur une GRILLE (i,j) : chaque formule du groupe
   est reproductible par deux indices entiers le long des deux vecteurs du
   niveau. Modèles : produit de deux Flory-Schulz (shapes `a` sur i, `b` sur
   j), log-normale bivariée de Wesslau (`alphaI`/`muI`, `alphaJ`/`muJ`,
   corrélation `rho`) ou normale bivariée (`muI`/`sigmaI`, `muJ`/`sigmaJ`,
   corrélation `rho`).

   I(i,j) = A·(1-a)·a^(i-1) · (1-b)·b^(j-1)      (number)
   I(i,j) = A·i·j·(1-a)·a^(i-1) · (1-b)·b^(j-1)  (mass)
   I(i,j) = A·f_W(i,j; alphaI, muI, alphaJ, muJ, rho)  (Wesslau 2D bivarié)

   Le reste est le jumeau du kernel 1D : Levenberg-Marquardt pondéré
   (unit / Poisson / Neyman), Jacobien par dérivées finies, bornes.
   ===================================================================== */

/* La valeur prédite d'une case (i,j). `i` et `j` sont les indices 1-based du
   groupe. Modèles :
   - `flory_schulz_2d` : produit de deux Flory-Schulz (A, a, b) ;
   - `wesslau_2d` : log-normale bivariée de Wesslau
     (A, alphaI, muI, alphaJ, muJ, rho), même paramétrage latent que la
     Wesslau 1D (coordonnée m0 = 1, variance en limite de Poisson = mu) avec
     tenseur de covariance [[muI, rho·√(muI·muJ)], [rho·√(muI·muJ), muJ]].
   - `bivariate_normal_2d` : normale bivariée (A, muI, sigmaI, muJ, sigmaJ,
     rho).
   options: {distribution:"number"|"mass", massWeighted}. */
export function evaluateDistribution2D(model,i,j,params,options={}){
    if(model!=="flory_schulz_2d"&&model!=="wesslau_2d"
        &&model!=="bivariate_normal_2d"){
        throw new TypeError(`Unknown 2D distribution model: ${model}`)
    }
    const amplitude=params[0]??0
    if(i<1||j<1||!Number.isFinite(i)||!Number.isFinite(j)||!(amplitude>=0)) return 0
    if(model==="flory_schulz_2d"){
        const [,shapeA=0,shapeB=0]=params;
        if(!(shapeA>0&&shapeA<1)||!(shapeB>0&&shapeB<1)) return 0;
        const pA=(1-shapeA)*Math.pow(shapeA,i-1);
        const pB=(1-shapeB)*Math.pow(shapeB,j-1);
        const weight=options.massWeighted===true||options.distribution==="mass" ? i*j : 1;
        return amplitude*weight*pA*pB;
    }
    if(model==="wesslau_2d"){
        const [,alphaI=0,muI=0,alphaJ=0,muJ=0,rho=0]=params;
        if(!(alphaI>1)||!(muI>0)||!(alphaJ>1)||!(muJ>0)||!(rho>-1&&rho<1)) return 0;
        const logAlphaI=Math.log(alphaI);
        const logAlphaJ=Math.log(alphaJ);
        const latentI=Math.log(i)/logAlphaI;
        const latentJ=Math.log(j)/logAlphaJ;
        const varianceI=muI;
        const varianceJ=muJ;
        const covariance=rho*Math.sqrt(varianceI*varianceJ);
        const determinant=varianceI*varianceJ-covariance*covariance;
        if(!(determinant>0)||!Number.isFinite(determinant)) return 0;
        const dI=latentI-muI;
        const dJ=latentJ-muJ;
        const quadratic=(varianceJ*dI*dI-2*covariance*dI*dJ+varianceI*dJ*dJ)/determinant;
        const tau=2*Math.PI;
        return amplitude/(i*j*logAlphaI*logAlphaJ*tau*Math.sqrt(determinant))*Math.exp(-0.5*quadratic);
    }
    // Bivariate normal model (amplitude, muI, sigmaI, muJ, sigmaJ, rho)
    if(model==="bivariate_normal_2d"){
        const [,muI=0,sigmaI=1,muJ=0,sigmaJ=1,rho=0]=params;
        if(!(sigmaI>0)||!(sigmaJ>0)||!(rho>-1&&rho<1)) return 0;
        const dI=i-muI;
        const dJ=j-muJ;
        const det=sigmaI*sigmaI*sigmaJ*sigmaJ*(1 - rho*rho);
        if(!(det>0)||!Number.isFinite(det)) return 0;
        const exponent = (sigmaJ*sigmaJ*dI*dI - 2*rho*sigmaI*sigmaJ*dI*dJ + sigmaI*sigmaI*dJ*dJ) / (2*det);
        const norm = 1/(2*Math.PI*sigmaI*sigmaJ*Math.sqrt(1 - rho*rho));
        const weight=options.massWeighted===true||options.distribution==="mass" ? i*j : 1;
        return amplitude*weight*norm*Math.exp(-exponent);
    }
    throw new TypeError(`Unknown 2D distribution model: ${model}`)
}

/* Poids de variance — l'homologue exact de varianceWeight du kernel 1D. */
export function varianceWeight2D(mode,prediction,observed){
    if(mode==="unit") return 1
    const variance=mode==="neyman"?observed:prediction
    return 1/Math.max(Number.isFinite(variance)?variance:0,1e-12)
}

const solveLinear=(matrix,rhs,size)=>{
    for(let pivot=0;pivot<size;pivot++){
        let best=pivot
        for(let row=pivot+1;row<size;row++){
            if(Math.abs(matrix[row*size+pivot])>Math.abs(matrix[best*size+pivot])) best=row
        }
        if(Math.abs(matrix[best*size+pivot])<1e-18) return false
        if(best!==pivot){
            for(let column=pivot;column<size;column++){
                [matrix[pivot*size+column],matrix[best*size+column]]=
                    [matrix[best*size+column],matrix[pivot*size+column]]
            }
            ;[rhs[pivot],rhs[best]]=[rhs[best],rhs[pivot]]
        }
        const diagonal=matrix[pivot*size+pivot]
        for(let column=pivot;column<size;column++) matrix[pivot*size+column]/=diagonal
        rhs[pivot]/=diagonal
        for(let row=0;row<size;row++){
            if(row===pivot) continue
            const factor=matrix[row*size+pivot]
            for(let column=pivot;column<size;column++) matrix[row*size+column]-=factor*matrix[pivot*size+column]
            rhs[row]-=factor*rhs[pivot]
        }
    }
    return true
}

export function fitDistribution2DKernelJS(payload){
    const {xi,xj,y,model,initial,lower,upper,options={}}=payload
    const count=initial.length
    const parameters=Array.from(initial,(value,index)=>Math.max(lower[index],Math.min(upper[index],value)))
    const trialParameters=Array.from(parameters)
    const predictions=new Float64Array(y.length)
    const trialPredictions=new Float64Array(y.length)
    const jacobian=new Float64Array(y.length*count)
    const normal=new Float64Array(count*count)
    const gradient=new Float64Array(count)
    const delta=new Float64Array(count)
    const varianceMode=options.variance??"poisson"
    const evaluate=(i,j,params)=>evaluateDistribution2D(model,i,j,params,options)
    const sseFor=(params,output,length)=>{
        let total=0
        for(let index=0;index<length;index++){
            const prediction=evaluate(xi[index],xj[index],params)
            output[index]=prediction
            const residual=prediction-y[index]
            total+=varianceWeight2D(varianceMode,prediction,y[index])*residual**2
        }
        return total
    }
    let sse=sseFor(parameters,predictions,y.length)
    let lambda=1e-3
    let converged=false
    let iterations=0
    const length=y.length
    for(let iteration=0;iteration<Math.max(1,Math.min(1000,payload.maxIterations??300));iteration++){
        iterations=iteration+1
        for(let parameter=0;parameter<count;parameter++){
            const step=Math.max(Math.abs(parameters[parameter])*1e-5,1e-7)
            trialParameters.splice(0,count,...parameters)
            trialParameters[parameter]=Math.min(parameters[parameter]+step,upper[parameter])
            if(trialParameters[parameter]===parameters[parameter]){
                trialParameters[parameter]=Math.max(parameters[parameter]-step,lower[parameter])
            }
            const actualStep=trialParameters[parameter]-parameters[parameter]
            if(actualStep===0) continue
            for(let index=0;index<length;index++){
                jacobian[index*count+parameter]=
                    (evaluate(xi[index],xj[index],trialParameters)-predictions[index])/actualStep
            }
        }
        normal.fill(0)
        gradient.fill(0)
        for(let index=0;index<length;index++){
            const weight=varianceWeight2D(varianceMode,predictions[index],y[index])
            const residual=y[index]-predictions[index]
            for(let a=0;a<count;a++){
                const ja=jacobian[index*count+a]
                gradient[a]+=weight*ja*residual
                for(let b=0;b<count;b++) normal[a*count+b]+=weight*ja*jacobian[index*count+b]
            }
        }
        const gradientNorm=Math.max(...gradient.map(value=>Math.abs(value)))
        if(gradientNorm<1e-10){converged=true;break}
        for(let index=0;index<count;index++){
            normal[index*count+index]+=lambda*(Math.abs(normal[index*count+index])+1e-9)
            delta[index]=gradient[index]
        }
        if(!solveLinear(normal,delta,count)){
            lambda*=10
            if(lambda>1e15) break
            continue
        }
        for(let index=0;index<count;index++){
            trialParameters[index]=Math.max(lower[index],Math.min(upper[index],parameters[index]+delta[index]))
        }
        const trialSse=sseFor(trialParameters,trialPredictions,length)
        if(Number.isFinite(trialSse)&&trialSse<sse){
            const improvement=sse-trialSse
            parameters.splice(0,count,...trialParameters)
            predictions.set(trialPredictions)
            sse=trialSse
            lambda=Math.max(lambda*0.3,1e-12)
            if(improvement<=1e-12*(1+sse)||Math.max(...delta.map(value=>Math.abs(value)))<1e-8){
                converged=true
                break
            }
        }else{
            lambda*=10
            if(lambda>1e15) break
        }
    }
    sse=sseFor(parameters,predictions,length)
    return {parameters,yPred:predictions,sse,converged,iterations}
}
