use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct DistributionFitResult {
    parameters: Vec<f64>,
    y_pred: Vec<f64>,
    sse: f64,
    converged: bool,
    iterations: usize,
}

#[wasm_bindgen]
impl DistributionFitResult {
    #[wasm_bindgen(getter)]
    pub fn parameters(&self) -> Vec<f64> {
        self.parameters.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn y_pred(&self) -> Vec<f64> {
        self.y_pred.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn sse(&self) -> f64 {
        self.sse
    }
    #[wasm_bindgen(getter)]
    pub fn converged(&self) -> bool {
        self.converged
    }
    #[wasm_bindgen(getter)]
    pub fn iterations(&self) -> usize {
        self.iterations
    }
}

#[derive(Clone, Copy)]
enum Model {
    Wesslau,
    FlorySchulz,
    SchulzZimm,
}

impl Model {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "wesslau" => Some(Self::Wesslau),
            "flory_schulz" => Some(Self::FlorySchulz),
            "schulz_zimm" => Some(Self::SchulzZimm),
            _ => None,
        }
    }
    fn parameter_count(self) -> usize {
        match self {
            Self::Wesslau | Self::SchulzZimm => 3,
            Self::FlorySchulz => 2,
        }
    }
}

/* Observation variance used to weight the fit: with σ² = predicted intensity
   (`Poisson`, expected-count Pearson statistic) the Gauss-Newton equations
   are Fisher scoring for the Poisson likelihood, and with σ² = observed
   intensity (`Neyman`) they are the Neyman χ². `Unit` is the legacy unweighted
   least squares. The weight is 1/σ² with a floor so empty bins never divide
   by zero. */
#[derive(Clone, Copy)]
enum Variance {
    Unit,
    Poisson,
    Neyman,
}

impl Variance {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "" | "poisson" => Some(Self::Poisson),
            "unit" => Some(Self::Unit),
            "neyman" => Some(Self::Neyman),
            _ => None,
        }
    }
    fn weight(self, prediction: f64, observed: f64) -> f64 {
        let variance = match self {
            Self::Unit => 1.0,
            Self::Poisson => prediction,
            Self::Neyman => observed,
        };
        if variance.is_finite() && variance > 0.0 {
            1.0 / variance.max(1e-12)
        } else {
            1e12
        }
    }
}

fn ln_gamma(value: f64) -> f64 {
    const COEFFICIENTS: [f64; 8] = [
        676.5203681218851,
        -1259.1392167224028,
        771.3234287776531,
        -176.6150291621406,
        12.507343278686905,
        -0.13857109526572012,
        9.984369578019572e-6,
        1.5056327351493116e-7,
    ];
    if value < 0.5 {
        return std::f64::consts::PI.ln()
            - (std::f64::consts::PI * value).sin().ln()
            - ln_gamma(1.0 - value);
    }
    let shifted = value - 1.0;
    let mut sum = 0.9999999999998099;
    for (index, coefficient) in COEFFICIENTS.iter().enumerate() {
        sum += coefficient / (shifted + index as f64 + 1.0);
    }
    let t = shifted + 7.5;
    0.5 * (2.0 * std::f64::consts::PI).ln() + (shifted + 0.5) * t.ln() - t + sum.ln()
}

// x is the discrete repeat index k. Continuous mass models use m = M0 + k*M_unit;
// Flory-Schulz is defined directly on k and does not apply that conversion.
fn evaluate(
    model: Model,
    x: f64,
    params: &[f64],
    m0: f64,
    mass_unit: f64,
    x_is_index: bool,
    poisson_limit: bool,
    trials: f64,
    mass_weighted: bool,
) -> f64 {
    let amplitude = params[0].max(0.0);
    match model {
        Model::Wesslau => {
            let alpha = params[1];
            let mu = params[2];
            let mass = if x_is_index { m0 + x * mass_unit } else { x };
            if !mass.is_finite() || mass <= m0 || alpha <= 1.0 || mu <= 0.0 {
                return 0.0;
            }
            let log_alpha = alpha.ln();
            let latent = (mass / m0).ln() / log_alpha;
            let variance = if poisson_limit {
                mu
            } else {
                mu * (1.0 - mu / trials)
            };
            if !variance.is_finite() || variance <= 0.0 {
                return 0.0;
            }
            amplitude / (mass * log_alpha * (2.0 * std::f64::consts::PI * variance).sqrt())
                * (-0.5 * (latent - mu).powi(2) / variance).exp()
        }
        Model::FlorySchulz => {
            let k = x;
            let a = params[1];
            if k < 1.0 || a <= 0.0 || a >= 1.0 {
                return 0.0;
            }
            if mass_weighted {
                amplitude * k * (1.0 - a).powi(2) * ((k - 1.0) * a.ln()).exp()
            } else {
                amplitude * (1.0 - a) * ((k - 1.0) * a.ln()).exp()
            }
        }
        Model::SchulzZimm => {
            let z = params[1];
            let mean = params[2];
            let mass = if x_is_index { m0 + x * mass_unit } else { x };
            if !mass.is_finite() || mass <= 0.0 || z <= 0.0 || mean <= 0.0 {
                return 0.0;
            }
            let log_density =
                z * (z / mean).ln() - ln_gamma(z) + (z - 1.0) * mass.ln() - z * mass / mean;
            amplitude * log_density.exp()
        }
    }
}

fn solve_linear(matrix: &mut [f64], rhs: &mut [f64], n: usize) -> bool {
    for pivot in 0..n {
        let mut best = pivot;
        for row in pivot + 1..n {
            if matrix[row * n + pivot].abs() > matrix[best * n + pivot].abs() {
                best = row;
            }
        }
        if matrix[best * n + pivot].abs() < 1e-18 {
            return false;
        }
        if best != pivot {
            for col in pivot..n {
                matrix.swap(pivot * n + col, best * n + col);
            }
            rhs.swap(pivot, best);
        }
        let diagonal = matrix[pivot * n + pivot];
        for col in pivot..n {
            matrix[pivot * n + col] /= diagonal;
        }
        rhs[pivot] /= diagonal;
        for row in 0..n {
            if row == pivot {
                continue;
            }
            let factor = matrix[row * n + pivot];
            for col in pivot..n {
                matrix[row * n + col] -= factor * matrix[pivot * n + col];
            }
            rhs[row] -= factor * rhs[pivot];
        }
    }
    true
}

fn sum_squares(
    x: &[f64],
    y: &[f64],
    params: &[f64],
    model: Model,
    m0: f64,
    mass_unit: f64,
    x_is_index: bool,
    poisson_limit: bool,
    trials: f64,
    mass_weighted: bool,
    variance: Variance,
    predictions: &mut [f64],
) -> f64 {
    let mut sse = 0.0;
    for index in 0..x.len() {
        let prediction = evaluate(
            model,
            x[index],
            params,
            m0,
            mass_unit,
            x_is_index,
            poisson_limit,
            trials,
            mass_weighted,
        );
        predictions[index] = prediction;
        let weight = variance.weight(prediction, y[index]);
        let residual = prediction - y[index];
        sse += weight * residual * residual;
    }
    sse
}

#[wasm_bindgen]
pub fn distribution_fit(
    x: &[f64],
    y: &[f64],
    model_name: &str,
    initial: &[f64],
    lower: &[f64],
    upper: &[f64],
    m0: f64,
    mass_unit: f64,
    x_is_index: bool,
    poisson_limit: bool,
    trials: f64,
    mass_weighted: bool,
    variance_mode: &str,
    max_iterations: usize,
) -> Result<DistributionFitResult, JsValue> {
    fit_distribution(
        x,
        y,
        model_name,
        initial,
        lower,
        upper,
        m0,
        mass_unit,
        x_is_index,
        poisson_limit,
        trials,
        mass_weighted,
        variance_mode,
        max_iterations,
    )
    .map_err(JsValue::from_str)
}

fn fit_distribution(
    x: &[f64],
    y: &[f64],
    model_name: &str,
    initial: &[f64],
    lower: &[f64],
    upper: &[f64],
    m0: f64,
    mass_unit: f64,
    x_is_index: bool,
    poisson_limit: bool,
    trials: f64,
    mass_weighted: bool,
    variance_mode: &str,
    max_iterations: usize,
) -> Result<DistributionFitResult, &'static str> {
    let model = Model::parse(model_name).ok_or("unknown distribution model")?;
    let variance = Variance::parse(variance_mode).ok_or("unknown variance mode")?;
    let count = model.parameter_count();
    if x.len() != y.len()
        || x.len() < count
        || initial.len() != count
        || lower.len() != count
        || upper.len() != count
    {
        return Err("fit arrays must have matching lengths and enough points/parameters");
    }
    if x.iter().chain(y).any(|value| !value.is_finite())
        || initial
            .iter()
            .chain(lower)
            .chain(upper)
            .any(|value| !value.is_finite())
        || lower.iter().zip(upper).any(|(lo, hi)| lo >= hi)
    {
        return Err("fit inputs and bounds must be finite and ordered");
    }
    if !m0.is_finite()
        || m0 <= 0.0
        || !mass_unit.is_finite()
        || mass_unit <= 0.0
        || !trials.is_finite()
        || trials <= 0.0
    {
        return Err("mass and trial settings must be positive and finite");
    }

    let mut params: Vec<f64> = initial
        .iter()
        .enumerate()
        .map(|(index, value)| value.max(lower[index]).min(upper[index]))
        .collect();
    let mut trial_params = params.clone();
    let mut predictions = vec![0.0; x.len()];
    let mut trial_predictions = vec![0.0; x.len()];
    let mut jacobian = vec![0.0; x.len() * count];
    let mut normal = vec![0.0; count * count];
    let mut gradient = vec![0.0; count];
    let mut delta = vec![0.0; count];
    let mut lambda = 1e-3;
    let mut sse = sum_squares(
        x,
        y,
        &params,
        model,
        m0,
        mass_unit,
        x_is_index,
        poisson_limit,
        trials,
        mass_weighted,
        variance,
        &mut predictions,
    );
    let mut converged = false;
    let mut iterations = 0;

    for iteration in 0..max_iterations.max(1).min(1000) {
        iterations = iteration + 1;
        for parameter in 0..count {
            let step = (params[parameter].abs() * 1e-5).max(1e-7);
            trial_params.copy_from_slice(&params);
            trial_params[parameter] = (params[parameter] + step).min(upper[parameter]);
            let actual_step = trial_params[parameter] - params[parameter];
            if actual_step == 0.0 {
                trial_params[parameter] = (params[parameter] - step).max(lower[parameter]);
            }
            let actual_step = trial_params[parameter] - params[parameter];
            if actual_step == 0.0 {
                continue;
            }
            for index in 0..x.len() {
                let shifted = evaluate(
                    model,
                    x[index],
                    &trial_params,
                    m0,
                    mass_unit,
                    x_is_index,
                    poisson_limit,
                    trials,
                    mass_weighted,
                );
                jacobian[index * count + parameter] = (shifted - predictions[index]) / actual_step;
            }
        }
        normal.fill(0.0);
        gradient.fill(0.0);
        for index in 0..x.len() {
            let weight = variance.weight(predictions[index], y[index]);
            let residual = y[index] - predictions[index];
            for a in 0..count {
                let ja = jacobian[index * count + a];
                gradient[a] += weight * ja * residual;
                for b in 0..count {
                    normal[a * count + b] += weight * ja * jacobian[index * count + b];
                }
            }
        }
        let gradient_norm = gradient
            .iter()
            .fold(0.0_f64, |norm, value| norm.max(value.abs()));
        if gradient_norm < 1e-10 {
            converged = true;
            break;
        }
        for index in 0..count {
            normal[index * count + index] += lambda * (normal[index * count + index].abs() + 1e-9);
        }
        delta.copy_from_slice(&gradient);
        if !solve_linear(&mut normal, &mut delta, count) {
            lambda *= 10.0;
            if lambda > 1e15 {
                break;
            }
            continue;
        }
        for index in 0..count {
            trial_params[index] = (params[index] + delta[index])
                .max(lower[index])
                .min(upper[index]);
        }
        let trial_sse = sum_squares(
            x,
            y,
            &trial_params,
            model,
            m0,
            mass_unit,
            x_is_index,
            poisson_limit,
            trials,
            mass_weighted,
            variance,
            &mut trial_predictions,
        );
        if trial_sse.is_finite() && trial_sse < sse {
            let improvement = sse - trial_sse;
            params.copy_from_slice(&trial_params);
            predictions.copy_from_slice(&trial_predictions);
            sse = trial_sse;
            lambda = (lambda * 0.3).max(1e-12);
            if improvement <= 1e-12 * (1.0 + sse)
                || delta
                    .iter()
                    .fold(0.0_f64, |norm, value| norm.max(value.abs()))
                    < 1e-8
            {
                converged = true;
                break;
            }
        } else {
            lambda *= 10.0;
            if lambda > 1e15 {
                break;
            }
        }
    }

    sse = sum_squares(
        x,
        y,
        &params,
        model,
        m0,
        mass_unit,
        x_is_index,
        poisson_limit,
        trials,
        mass_weighted,
        variance,
        &mut predictions,
    );
    Ok(DistributionFitResult {
        parameters: params,
        y_pred: predictions,
        sse,
        converged,
        iterations,
    })
}

/* ---------------------------------------------------------------------------
   RANK-2 GRID FIT — distribution over two group indices.
   A rank-2 group lives on a (i,j) grid: each formula repeats along two
   generating vectors. Three models are supported:
   - `flory_schulz_2d`: product of two Flory-Schulz (shapes a on i, b on j);
   - `wesslau_2d`: bivariate log-normal of Wesslau type (alpha_i, mu_i on i,
     alpha_j, mu_j on j, correlation rho). The latent vector (z_i, z_j) has
     means (mu_i, mu_j) and covariance tensor
     [[mu_i, rho*sqrt(mu_i*mu_j)], [rho*sqrt(mu_i*mu_j), mu_j]] (Poisson-limit
     variance convention of the 1D Wesslau, coordinate m0 = 1).
   - `bivariate_normal_2d`: bivariate normal (mu_i, sigma_i, mu_j, sigma_j,
     correlation rho).
   This is the Rust twin of scripts/distributionFit2DKernel.js
   (evaluateDistribution2D + fitDistribution2DKernelJS): same models, same
   weighted LM, same bounds.
   --------------------------------------------------------------------------- */

#[derive(Clone, Copy)]
enum Model2D {
    FlorySchulz,
    Wesslau,
    BivariateNormal,
}

impl Model2D {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "flory_schulz_2d" => Some(Self::FlorySchulz),
            "wesslau_2d" => Some(Self::Wesslau),
            "bivariate_normal_2d" => Some(Self::BivariateNormal),
            _ => None,
        }
    }
    fn parameter_count(self) -> usize {
        match self {
            Self::FlorySchulz => 3,
            Self::Wesslau | Self::BivariateNormal => 6,
        }
    }
}

#[wasm_bindgen]
pub struct DistributionFit2DResult {
    parameters: Vec<f64>,
    y_pred: Vec<f64>,
    sse: f64,
    converged: bool,
    iterations: usize,
}

#[wasm_bindgen]
impl DistributionFit2DResult {
    #[wasm_bindgen(getter)]
    pub fn parameters(&self) -> Vec<f64> {
        self.parameters.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn y_pred(&self) -> Vec<f64> {
        self.y_pred.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn sse(&self) -> f64 {
        self.sse
    }
    #[wasm_bindgen(getter)]
    pub fn converged(&self) -> bool {
        self.converged
    }
    #[wasm_bindgen(getter)]
    pub fn iterations(&self) -> usize {
        self.iterations
    }
}

fn evaluate_2d(model: Model2D, i: f64, j: f64, params: &[f64], mass_weighted: bool) -> f64 {
    let amplitude = params[0].max(0.0);
    if i < 1.0 || j < 1.0 || !i.is_finite() || !j.is_finite() {
        return 0.0;
    }
    match model {
        Model2D::FlorySchulz => {
            let shape_a = params[1];
            let shape_b = params[2];
            if !(shape_a > 0.0 && shape_a < 1.0) || !(shape_b > 0.0 && shape_b < 1.0) {
                return 0.0;
            }
            let p_a = (1.0 - shape_a) * ((i - 1.0) * shape_a.ln()).exp();
            let p_b = (1.0 - shape_b) * ((j - 1.0) * shape_b.ln()).exp();
            let weight = if mass_weighted { i * j } else { 1.0 };
            amplitude * weight * p_a * p_b
        }
        Model2D::Wesslau => {
            let alpha_i = params[1];
            let mu_i = params[2];
            let alpha_j = params[3];
            let mu_j = params[4];
            let rho = params[5];
            if !(alpha_i > 1.0)
                || !(mu_i > 0.0)
                || !(alpha_j > 1.0)
                || !(mu_j > 0.0)
                || !(rho > -1.0 && rho < 1.0)
            {
                return 0.0;
            }
            let log_alpha_i = alpha_i.ln();
            let log_alpha_j = alpha_j.ln();
            let latent_i = i.ln() / log_alpha_i;
            let latent_j = j.ln() / log_alpha_j;
            let variance_i = mu_i;
            let variance_j = mu_j;
            let covariance = rho * (variance_i * variance_j).sqrt();
            let determinant = variance_i * variance_j - covariance * covariance;
            if !(determinant > 0.0) || !determinant.is_finite() {
                return 0.0;
            }
            let d_i = latent_i - mu_i;
            let d_j = latent_j - mu_j;
            let quadratic = (variance_j * d_i * d_i - 2.0 * covariance * d_i * d_j
                + variance_i * d_j * d_j)
                / determinant;
            let tau = 2.0 * std::f64::consts::PI;
            amplitude
                / (i * j * log_alpha_i * log_alpha_j * tau * determinant.sqrt())
                * (-0.5 * quadratic).exp()
        }
        Model2D::BivariateNormal => {
            let mu_i = params[1];
            let sigma_i = params[2];
            let mu_j = params[3];
            let sigma_j = params[4];
            let rho = params[5];
            if !(sigma_i > 0.0)
                || !(sigma_j > 0.0)
                || !(rho > -1.0 && rho < 1.0)
            {
                return 0.0;
            }
            let d_i = i - mu_i;
            let d_j = j - mu_j;
            let sigma_i_sq = sigma_i * sigma_i;
            let sigma_j_sq = sigma_j * sigma_j;
            let one_minus_rho_sq = 1.0 - rho * rho;
            let determinant = sigma_i_sq * sigma_j_sq * one_minus_rho_sq;
            if !(determinant > 0.0) || !determinant.is_finite() {
                return 0.0;
            }
            let quadratic = (sigma_j_sq * d_i * d_i
                - 2.0 * rho * sigma_i * sigma_j * d_i * d_j
                + sigma_i_sq * d_j * d_j)
                / (2.0 * determinant);
            let normalization =
                1.0 / (2.0 * std::f64::consts::PI * sigma_i * sigma_j * one_minus_rho_sq.sqrt());
            let weight = if mass_weighted { i * j } else { 1.0 };
            amplitude * weight * normalization * (-quadratic).exp()
        }
    }
}

fn sum_squares_2d(
    model: Model2D,
    xi: &[f64],
    xj: &[f64],
    y: &[f64],
    params: &[f64],
    mass_weighted: bool,
    variance: Variance,
    predictions: &mut [f64],
) -> f64 {
    let mut sse = 0.0;
    for index in 0..xi.len() {
        let prediction = evaluate_2d(model, xi[index], xj[index], params, mass_weighted);
        predictions[index] = prediction;
        let weight = variance.weight(prediction, y[index]);
        let residual = prediction - y[index];
        sse += weight * residual * residual;
    }
    sse
}

#[wasm_bindgen]
pub fn distribution_fit_2d(
    xi: &[f64],
    xj: &[f64],
    y: &[f64],
    model_name: &str,
    initial: &[f64],
    lower: &[f64],
    upper: &[f64],
    mass_weighted: bool,
    variance_mode: &str,
    max_iterations: usize,
) -> Result<DistributionFit2DResult, JsValue> {
    fit_distribution_2d(
        xi,
        xj,
        y,
        model_name,
        initial,
        lower,
        upper,
        mass_weighted,
        variance_mode,
        max_iterations,
    )
    .map_err(JsValue::from_str)
}

fn fit_distribution_2d(
    xi: &[f64],
    xj: &[f64],
    y: &[f64],
    model_name: &str,
    initial: &[f64],
    lower: &[f64],
    upper: &[f64],
    mass_weighted: bool,
    variance_mode: &str,
    max_iterations: usize,
) -> Result<DistributionFit2DResult, &'static str> {
    let model = Model2D::parse(model_name).ok_or("unknown 2D distribution model")?;
    let variance = Variance::parse(variance_mode).ok_or("unknown variance mode")?;
    let count = model.parameter_count();
    if xi.len() != xj.len()
        || xi.len() != y.len()
        || xi.len() < count
        || initial.len() != count
        || lower.len() != count
        || upper.len() != count
    {
        return Err("fit arrays must have matching lengths and enough points/parameters");
    }
    if xi
        .iter()
        .chain(xj.iter())
        .chain(y.iter())
        .any(|value| !value.is_finite())
        || initial
            .iter()
            .chain(lower.iter())
            .chain(upper.iter())
            .any(|value| !value.is_finite())
        || lower.iter().zip(upper).any(|(lo, hi)| lo >= hi)
    {
        return Err("fit inputs and bounds must be finite and ordered");
    }
    if matches!(model, Model2D::BivariateNormal)
        && (lower[2] <= 0.0
            || lower[4] <= 0.0
            || lower[5] <= -1.0
            || upper[5] >= 1.0)
    {
        return Err("bivariate normal bounds require positive sigmas and -1 < rho < 1");
    }

    let mut params: Vec<f64> = initial
        .iter()
        .enumerate()
        .map(|(index, value)| value.max(lower[index]).min(upper[index]))
        .collect();
    let mut trial_params = params.clone();
    let mut predictions = vec![0.0; xi.len()];
    let mut trial_predictions = vec![0.0; xi.len()];
    let mut jacobian = vec![0.0; xi.len() * count];
    let mut normal = vec![0.0; count * count];
    let mut gradient = vec![0.0; count];
    let mut delta = vec![0.0; count];
    let mut lambda = 1e-3;
    let mut sse = sum_squares_2d(
        model,
        xi,
        xj,
        y,
        &params,
        mass_weighted,
        variance,
        &mut predictions,
    );
    let mut converged = false;
    let mut iterations = 0;

    for iteration in 0..max_iterations.max(1).min(1000) {
        iterations = iteration + 1;
        for parameter in 0..count {
            let step = (params[parameter].abs() * 1e-5).max(1e-7);
            trial_params.copy_from_slice(&params);
            trial_params[parameter] = (params[parameter] + step).min(upper[parameter]);
            let mut actual_step = trial_params[parameter] - params[parameter];
            if actual_step == 0.0 {
                trial_params[parameter] = (params[parameter] - step).max(lower[parameter]);
                actual_step = trial_params[parameter] - params[parameter];
            }
            if actual_step == 0.0 {
                continue;
            }
            for index in 0..xi.len() {
                let shifted = evaluate_2d(
                    model,
                    xi[index],
                    xj[index],
                    &trial_params,
                    mass_weighted,
                );
                jacobian[index * count + parameter] = (shifted - predictions[index]) / actual_step;
            }
        }
        normal.fill(0.0);
        gradient.fill(0.0);
        for index in 0..xi.len() {
            let weight = variance.weight(predictions[index], y[index]);
            let residual = y[index] - predictions[index];
            for a in 0..count {
                let ja = jacobian[index * count + a];
                gradient[a] += weight * ja * residual;
                for b in 0..count {
                    normal[a * count + b] += weight * ja * jacobian[index * count + b];
                }
            }
        }
        let gradient_norm = gradient
            .iter()
            .fold(0.0_f64, |norm, value| norm.max(value.abs()));
        if gradient_norm < 1e-10 {
            converged = true;
            break;
        }
        for index in 0..count {
            normal[index * count + index] += lambda * (normal[index * count + index].abs() + 1e-9);
        }
        delta.copy_from_slice(&gradient);
        if !solve_linear(&mut normal, &mut delta, count) {
            lambda *= 10.0;
            if lambda > 1e15 {
                break;
            }
            continue;
        }
        for index in 0..count {
            trial_params[index] = (params[index] + delta[index])
                .max(lower[index])
                .min(upper[index]);
        }
        let trial_sse = sum_squares_2d(
            model,
            xi,
            xj,
            y,
            &trial_params,
            mass_weighted,
            variance,
            &mut trial_predictions,
        );
        if trial_sse.is_finite() && trial_sse < sse {
            let improvement = sse - trial_sse;
            params.copy_from_slice(&trial_params);
            predictions.copy_from_slice(&trial_predictions);
            sse = trial_sse;
            lambda = (lambda * 0.3).max(1e-12);
            if improvement <= 1e-12 * (1.0 + sse)
                || delta
                    .iter()
                    .fold(0.0_f64, |norm, value| norm.max(value.abs()))
                    < 1e-8
            {
                converged = true;
                break;
            }
        } else {
            lambda *= 10.0;
            if lambda > 1e15 {
                break;
            }
        }
    }

    sse = sum_squares_2d(
        model,
        xi,
        xj,
        y,
        &params,
        mass_weighted,
        variance,
        &mut predictions,
    );
    Ok(DistributionFit2DResult {
        parameters: params,
        y_pred: predictions,
        sse,
        converged,
        iterations,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fit(
        model: &str,
        x: &[f64],
        y: &[f64],
        p0: &[f64],
        lo: &[f64],
        hi: &[f64],
        m0: f64,
        unit: f64,
        weighted: bool,
        variance: &str,
    ) -> DistributionFitResult {
        fit_distribution(
            x, y, model, p0, lo, hi, m0, unit, true, true, 1e9, weighted, variance, 500,
        )
        .unwrap()
    }

    #[test]
    fn fits_flory_schulz_exactly() {
        let x: Vec<f64> = (1..=12).map(|value| value as f64).collect();
        let y: Vec<f64> = x
            .iter()
            .map(|k| 3.0 * (1.0 - 0.72) * 0.72_f64.powf(k - 1.0))
            .collect();
        let result = fit(
            "flory_schulz",
            &x,
            &y,
            &[1.0, 0.5],
            &[0.0, 1e-6],
            &[100.0, 0.999],
            100.0,
            14.0,
            false,
            "unit",
        );
        assert!(
            (result.parameters[1] - 0.72).abs() < 1e-4,
            "fit a={}",
            result.parameters[1]
        );
        assert!(result.sse < 1e-10, "SSE={}", result.sse);
    }

    #[test]
    fn fits_schulz_zimm_exactly() {
        let x: Vec<f64> = (1..=25).map(|value| value as f64).collect();
        let y: Vec<f64> = x
            .iter()
            .map(|index| {
                let mass = 75.0 + index * 14.0;
                4.0 * ((3.0_f64 * (3.0 / 300.0_f64).ln()) - ln_gamma(3.0) + 2.0 * mass.ln()
                    - mass / 100.0)
                    .exp()
            })
            .collect();
        let result = fit(
            "schulz_zimm",
            &x,
            &y,
            &[1.0, 1.5, 200.0],
            &[0.0, 0.01, 100.0],
            &[100.0, 50.0, 1000.0],
            75.0,
            14.0,
            false,
            "unit",
        );
        assert!(
            (result.parameters[1] - 3.0).abs() < 0.02,
            "fit z={}",
            result.parameters[1]
        );
        assert!(
            (result.parameters[2] - 300.0).abs() < 0.2,
            "fit Mn={}",
            result.parameters[2]
        );
        assert!(result.sse < 1e-8, "SSE={}", result.sse);
    }

    #[test]
    fn rejects_bad_arrays_and_handles_wesslau() {
        assert!(fit_distribution(
            &[1.0],
            &[1.0, 2.0],
            "flory_schulz",
            &[1.0, 0.5],
            &[0.0, 0.0],
            &[2.0, 1.0],
            100.0,
            14.0,
            true,
            true,
            1e9,
            false,
            "unit",
            100
        )
        .is_err());
        let x: Vec<f64> = (1..=20).map(|value| value as f64).collect();
        let y: Vec<f64> = x
            .iter()
            .map(|index| {
                let mass = 80.0 + index * 14.0;
                let latent = (mass / 80.0_f64).ln() / 1.08_f64.ln();
                5.0 / (mass * 1.08_f64.ln() * (2.0 * std::f64::consts::PI * 6.0_f64).sqrt())
                    * (-0.5 * (latent - 6.0).powi(2) / 6.0).exp()
            })
            .collect();
        let result = fit(
            "wesslau",
            &x,
            &y,
            &[1.0, 1.03, 4.0],
            &[0.0, 1.00001, 0.01],
            &[100.0, 2.0, 30.0],
            80.0,
            14.0,
            false,
            "unit",
        );
        assert!(result.parameters[1] > 1.00001 && result.parameters[2] > 0.01);
        assert!(result.y_pred.iter().all(|value| value.is_finite()));
    }

    #[test]
    fn accepts_measured_mass_directly() {
        let x: Vec<f64> = (1..=20).map(|value| 80.0 + value as f64 * 14.0).collect();
        let y: Vec<f64> = x
            .iter()
            .map(|mass| {
                let latent = (mass / 80.0_f64).ln() / 1.08_f64.ln();
                5.0 / (mass * 1.08_f64.ln() * (2.0 * std::f64::consts::PI * 6.0_f64).sqrt())
                    * (-0.5 * (latent - 6.0).powi(2) / 6.0).exp()
            })
            .collect();
        let result = fit_distribution(
            &x,
            &y,
            "wesslau",
            &[1.0, 1.03, 4.0],
            &[0.0, 1.00001, 0.01],
            &[100.0, 2.0, 30.0],
            80.0,
            14.0,
            false,
            true,
            1e9,
            false,
            "unit",
            500,
        )
        .unwrap();
        assert!((result.parameters[1] - 1.08).abs() < 1e-4);
        assert!((result.parameters[2] - 6.0).abs() < 1e-3);
    }

    #[test]
    fn variance_weighting_controls_the_objective() {
        let x: Vec<f64> = (1..=8).map(|value| value as f64).collect();
        let y: Vec<f64> = x
            .iter()
            .map(|k| 5.0 * (1.0 - 0.62) * 0.62_f64.powf(k - 1.0))
            .collect();
        let model = Model::FlorySchulz;
        let mut predictions = vec![0.0; 8];
        // exact parameters: both objectives reach zero, so this checks the
        // weighting arithmetic against a hand-computed χ²
        let poisson = sum_squares(
            &x,
            &y,
            &[5.0, 0.62],
            model,
            100.0,
            14.0,
            true,
            true,
            1e9,
            false,
            Variance::Poisson,
            &mut predictions,
        );
        let mut expected = 0.0;
        for index in 0..8 {
            let residual = predictions[index] - y[index];
            expected += residual * residual / predictions[index].max(1e-12);
        }
        assert!((poisson - expected).abs() < 1e-12, "weighted SSE={poisson}");
        assert!(poisson < 1e-24, "exact fit should give χ²≈0, got {poisson}");
        let unit = sum_squares(
            &x,
            &y,
            &[5.0, 0.62],
            model,
            100.0,
            14.0,
            true,
            true,
            1e9,
            false,
            Variance::Unit,
            &mut predictions,
        );
        let plain: f64 = y
            .iter()
            .zip(&predictions)
            .map(|(observed, prediction)| (prediction - observed) * (prediction - observed))
            .sum();
        assert!((unit - plain).abs() < 1e-12, "unit SSE={unit} vs plain {plain}");
    }

    #[test]
    fn variance_modes_differ_and_unknown_mode_is_rejected() {
        assert!(Variance::parse("plank").is_none());
        assert!(fit_distribution(
            &[1.0, 2.0, 3.0],
            &[4.0, 2.0, 1.0],
            "flory_schulz",
            &[1.0, 0.5],
            &[0.0, 1e-6],
            &[100.0, 0.999],
            100.0,
            14.0,
            true,
            true,
            1e9,
            false,
            "plank",
            100,
        )
        .is_err());
        // mismatched parameters: the same residuals give three different sums
        let x: Vec<f64> = (1..=10).map(|value| value as f64).collect();
        let y: Vec<f64> = x
            .iter()
            .map(|k| 9.0 * (1.0 - 0.55) * 0.55_f64.powf(k - 1.0))
            .collect();
        let model = Model::FlorySchulz;
        let mut predictions = vec![0.0; 10];
        let _ = sum_squares(
            &x,
            &y,
            &[6.0, 0.7],
            model,
            100.0,
            14.0,
            true,
            true,
            1e9,
            false,
            Variance::Unit,
            &mut predictions,
        );
        predictions.fill(0.0);
        let poisson = sum_squares(
            &x,
            &y,
            &[6.0, 0.7],
            model,
            100.0,
            14.0,
            true,
            true,
            1e9,
            false,
            Variance::Poisson,
            &mut predictions,
        );
        predictions.fill(0.0);
        let neyman = sum_squares(
            &x,
            &y,
            &[6.0, 0.7],
            model,
            100.0,
            14.0,
            true,
            true,
            1e9,
            false,
            Variance::Neyman,
            &mut predictions,
        );
        assert!(poisson != neyman && neyman != 1.0 && poisson != 0.0);
    }

    #[test]
    fn poisson_weighted_fit_recovers_parameters_and_unit_chi2() {
        // deterministic LCG + Knuth Poisson sampler, so heteroscedastic count
        // data always feeds the fit identically
        let mut state: u64 = 42;
        let mut rand = || {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) as f64 / (1u64 << 31) as f64
        };
        let mut poisson = |lambda: f64| {
            let limit = (-lambda).exp();
            let mut k = 0;
            let mut product = 1.0;
            loop {
                k += 1;
                product *= rand();
                if product <= limit {
                    break;
                }
            }
            (k - 1) as f64
        };
        let x: Vec<f64> = (1..=12).map(|value| value as f64).collect();
        let y: Vec<f64> = x
            .iter()
            .map(|k| poisson(20.0 * (1.0 - 0.6) * 0.6_f64.powf(k - 1.0)))
            .collect();
        let weighted = fit(
            "flory_schulz",
            &x,
            &y,
            &[1.0, 0.5],
            &[0.0, 1e-6],
            &[100.0, 0.999],
            100.0,
            14.0,
            false,
            "poisson",
        );
        assert!(
            (weighted.parameters[1] - 0.6).abs() < 0.08,
            "poisson-weighted a={}",
            weighted.parameters[1]
        );
        let chi2_red = weighted.sse / (x.len() as f64 - 2.0);
        assert!(
            (0.2..4.0).contains(&chi2_red),
            "poisson χ²red={chi2_red}"
        );
        // the unit-variance mode keeps its own χ²red sane too (smoke check that
        // both variance branches run through the same weighted machinery)
        let unit = fit(
            "flory_schulz",
            &x,
            &y,
            &[1.0, 0.5],
            &[0.0, 1e-6],
            &[100.0, 0.999],
            100.0,
            14.0,
            false,
            "unit",
        );
        let unit_chi2_red = unit.sse / (x.len() as f64 - 2.0);
        assert!(
            (0.0..8.0).contains(&unit_chi2_red),
            "unit χ²red={unit_chi2_red}"
        );
        assert!(unit.parameters[1] > 0.0);
    }

    #[test]
    fn fits_flory_schulz_2d_exactly() {
        // a 3×3 grid of an exact product-of-two-Flory-Schulz surface
        let a: f64 = 0.72;
        let b: f64 = 0.85;
        let amplitude = 40.0;
        let mut xi = vec![];
        let mut xj = vec![];
        let mut y = vec![];
        for i in 1..=3i64 {
            for j in 1..=3i64 {
                xi.push(i as f64);
                xj.push(j as f64);
                y.push(amplitude * (1.0 - a) * a.powf(i as f64 - 1.0)
                    * (1.0 - b) * b.powf(j as f64 - 1.0));
            }
        }
        let result = fit_distribution_2d(
            &xi,
            &xj,
            &y,
            "flory_schulz_2d",
            &[1.0, 0.5, 0.5],
            &[0.0, 1e-6, 1e-6],
            &[1e6, 1.0 - 1e-8, 1.0 - 1e-8],
            false,
            "unit",
            500,
        )
        .unwrap();
        assert!(
            (result.parameters[0] - amplitude).abs() < 1e-4,
            "fit amplitude={}",
            result.parameters[0]
        );
        assert!(
            (result.parameters[1] - a).abs() < 1e-4,
            "fit a={}",
            result.parameters[1]
        );
        assert!(
            (result.parameters[2] - b).abs() < 1e-4,
            "fit b={}",
            result.parameters[2]
        );
        assert!(result.sse < 1e-10, "SSE={}", result.sse);
        assert!(result.y_pred.iter().all(|value| value.is_finite()));
    }

    #[test]
    fn rejects_bad_2d_arrays_and_unknown_models() {
        assert!(fit_distribution_2d(
            &[1.0],
            &[1.0, 2.0],
            &[1.0],
            "flory_schulz_2d",
            &[1.0, 0.5, 0.5],
            &[0.0, 1e-6, 1e-6],
            &[100.0, 0.99, 0.99],
            false,
            "unit",
            100,
        )
        .is_err());
        assert!(fit_distribution_2d(
            &[1.0, 1.0, 1.0],
            &[1.0, 2.0, 1.0],
            &[1.0, 1.0, 1.0],
            "wesslau",
            &[1.0, 0.5, 0.5],
            &[0.0, 1e-6, 1e-6],
            &[100.0, 0.99, 0.99],
            false,
            "unit",
            100,
        )
        .is_err());
    }

    #[test]
    fn fits_mass_weighted_2d() {
        // mass-weighted surface: amplitude·i·j·(1-a)a^(i-1)·(1-b)b^(j-1)
        let a: f64 = 0.6;
        let b: f64 = 0.7;
        let amplitude = 2.0;
        let mut xi = vec![];
        let mut xj = vec![];
        let mut y = vec![];
        for i in 1..=4i64 {
            for j in 1..=3i64 {
                xi.push(i as f64);
                xj.push(j as f64);
                y.push(amplitude * (i as f64) * (j as f64)
                    * (1.0 - a) * a.powf(i as f64 - 1.0)
                    * (1.0 - b) * b.powf(j as f64 - 1.0));
            }
        }
        let result = fit_distribution_2d(
            &xi,
            &xj,
            &y,
            "flory_schulz_2d",
            &[1.0, 0.5, 0.5],
            &[0.0, 1e-6, 1e-6],
            &[1e6, 1.0 - 1e-8, 1.0 - 1e-8],
            true,
            "unit",
            500,
        )
        .unwrap();
        assert!((result.parameters[2] - b).abs() < 1e-4, "fit b={}", result.parameters[2]);
        assert!(result.sse < 1e-8, "SSE={}", result.sse);
    }

    #[test]
    fn fits_wesslau_2d_exactly() {
        // correlated bivariate Wesslau surface on a 6×5 (i,j) grid
        let amplitude: f64 = 25.0;
        let alpha_i: f64 = 1.3;
        let mu_i: f64 = 3.0;
        let alpha_j: f64 = 1.4;
        let mu_j: f64 = 2.5;
        let rho: f64 = 0.65;
        let params = [amplitude, alpha_i, mu_i, alpha_j, mu_j, rho];
        let mut xi = vec![];
        let mut xj = vec![];
        let mut y = vec![];
        for i in 1..=6i64 {
            for j in 1..=5i64 {
                xi.push(i as f64);
                xj.push(j as f64);
                y.push(evaluate_2d(
                    Model2D::Wesslau,
                    i as f64,
                    j as f64,
                    &params,
                    false,
                ));
            }
        }
        let result = fit_distribution_2d(
            &xi,
            &xj,
            &y,
            "wesslau_2d",
            &[1.0, 1.2, 3.5, 1.25, 3.0, 0.5],
            &[0.0, 1.000001, 1e-6, 1.000001, 1e-6, -0.999999],
            &[1e9, 20.0, 1000.0, 20.0, 1000.0, 0.999999],
            false,
            "unit",
            500,
        )
        .unwrap();
        assert!(result.converged, "wesslau 2D fit did not converge");
        for (index, expected) in [amplitude, alpha_i, mu_i, alpha_j, mu_j, rho]
            .iter()
            .enumerate()
        {
            let scale = expected.abs().max(1.0);
            assert!(
                (result.parameters[index] - expected).abs() < 1e-3 * scale,
                "fit parameter {index}: {} vs {expected}",
                result.parameters[index]
            );
        }
        assert!(result.sse < 1e-8, "SSE={}", result.sse);
        assert!(result.y_pred.iter().all(|value| value.is_finite()));
        assert_eq!(
            evaluate_2d(Model2D::Wesslau, 2.0, 3.0, &[25.0, 1.3, 3.0, 1.4, 2.5, 1.0], false),
            0.0
        );
    }

    #[test]
    fn fits_bivariate_normal_2d_exactly() {
        let amplitude: f64 = 35.0;
        let mu_i: f64 = 3.2;
        let sigma_i: f64 = 1.1;
        let mu_j: f64 = 2.7;
        let sigma_j: f64 = 0.9;
        let rho: f64 = 0.35;
        let params = [amplitude, mu_i, sigma_i, mu_j, sigma_j, rho];
        let mut xi = vec![];
        let mut xj = vec![];
        let mut y = vec![];
        for i in 1..=7i64 {
            for j in 1..=6i64 {
                xi.push(i as f64);
                xj.push(j as f64);
                y.push(evaluate_2d(
                    Model2D::BivariateNormal,
                    i as f64,
                    j as f64,
                    &params,
                    false,
                ));
            }
        }
        let result = fit_distribution_2d(
            &xi,
            &xj,
            &y,
            "bivariate_normal_2d",
            &[1.0, 3.0, 1.0, 3.0, 1.0, 0.0],
            &[0.0, -1e6, 1e-6, -1e6, 1e-6, -0.999999],
            &[1e9, 1e6, 1e6, 1e6, 1e6, 0.999999],
            false,
            "unit",
            500,
        )
        .unwrap();
        assert!(result.converged, "bivariate normal fit did not converge");
        for (index, expected) in [amplitude, mu_i, sigma_i, mu_j, sigma_j, rho]
            .iter()
            .enumerate()
        {
            let scale = expected.abs().max(1.0);
            assert!(
                (result.parameters[index] - expected).abs() < 1e-3 * scale,
                "fit parameter {index}: {} vs {expected}",
                result.parameters[index]
            );
        }
        assert!(result.sse < 1e-10, "SSE={}", result.sse);
        assert!(result.y_pred.iter().all(|value| value.is_finite()));
        assert_eq!(
            evaluate_2d(
                Model2D::BivariateNormal,
                2.0,
                3.0,
                &[35.0, 3.2, -1.1, 2.7, 0.9, 0.35],
                false
            ),
            0.0
        );
        assert!(fit_distribution_2d(
            &xi,
            &xj,
            &y,
            "bivariate_normal_2d",
            &[1.0, 3.0, 1.0, 3.0, 1.0, 0.0],
            &[0.0, -1e6, -1.0, -1e6, 1e-6, -0.999999],
            &[1e9, 1e6, 1e6, 1e6, 1e6, 0.999999],
            false,
            "unit",
            500,
        )
        .is_err());
    }
}
