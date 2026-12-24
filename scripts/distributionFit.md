# Distribution fits

`fitDistribution(x, y, options)` accepts `Float64Array` values and returns a
promise with named parameters, predictions, SSE, RMSE, raw and reduced χ²,
the χ² survival p-value, R², AIC/AICc/BIC, convergence state, and the number of
filtered observations.
`compareModels(x, y, models, options)` fits every requested model and sorts by
AICc (lowest first).

The public default treats `x` as the measured mass. For a discrete repeat index
`k`, pass `xIsIndex: true` and a repeat mass `massUnit`; continuous models then
evaluate at `m = M0 + k * massUnit`. Weßlau's `M0` must be known or supplied; if
omitted it is initialized below the smallest positive mass. Its `alpha` and
`mu` are free. `poisson_limit` defaults to true; set it false and `N` to use the
finite-binomial variance. Flory-Schulz uses `a` and supports `distribution:
"number"` or `distribution: "mass"`. Schulz-Zimm fits shape `z` and number
average mass `Mn`, with dispersity `Đ = 1 + 1/z`. `p0`, per-parameter `bounds`,
`normalizeY`, and `maxIterations` are optional.

## Noise model (`variance` option)

Every fit is a WEIGHTED least squares: the objective is
`Σ (ŷᵢ − yᵢ)² / σᵢ²`, and the Gauss–Newton normal equations carry the same
weights, so with σᵢ² = ŷᵢ the iterations are the Fisher scoring of the Poisson
likelihood. `variance` selects the observation variance:

| value      | variance σᵢ²    | objective                                  |
|------------|-----------------|--------------------------------------------|
| `poisson`  | ŷᵢ (prediction) | Pearson statistic (Poisson goodness of fit)|
| `neyman`   | yᵢ (observed)   | Neyman χ²                                  |
| `unit`     | 1               | legacy unweighted SSE (default before this)|

Weights are `1/σᵢ²` with a floor so empty bins never divide by zero. The
reported `chi2` is recomputed on the ORIGINAL intensity scale with the same
variance rule (`chi2Red = chi2/dof`), and `pValue = Q(dof/2, chi2/2)` is the
upper regularised incomplete gamma (Numerical Recipes `gser`/`gcf`), i.e. the
probability that a random sample from the fitted model gives a χ² at least this
large. With `variance: "unit"` the p-value is only meaningful if unit variance
is appropriate for the data; `"poisson"` is the default and the natural choice
for count (mass-spectrometric) intensities.

```js
import {fitDistribution,compareModels} from "./distributionFit.js"

const x=Float64Array.from([1,2,3,4,5,6])
const y=Float64Array.from([90,62,43,30,21,15])
const fit=await fitDistribution(x,y,{model:"flory_schulz",variance:"poisson"})
console.log(fit.parameters,fit.rmse,fit.chi2,fit.chi2Red,fit.pValue,fit.yPred)

const comparison=await compareModels(x,y,["flory_schulz","schulz_zimm"],{
    xIsIndex:true,m0:100,massUnit:14
})
console.log(comparison.best.model,comparison.best.aicc)
```

The Rust/WASM entry point is `distribution_fit`. The worker passes `Float64Array`
inputs directly to it; the same kernel is mirrored in `distributionFitKernel.js`
for browsers where WASM or workers are unavailable.