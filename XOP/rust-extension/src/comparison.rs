use wasm_bindgen::prelude::*;

const MAX_BINS: usize = 4096;

#[wasm_bindgen]
pub fn comparison_rebin(
    xs: &[f64],
    ys: &[f64],
    offsets: &[u32],
    requested_width: f64,
    requested_min_x: f64,
    requested_max_x: f64,
) -> Result<Vec<f64>, JsValue> {
    if xs.len() != ys.len() || offsets.is_empty() || offsets[0] != 0 {
        return Err(JsValue::from_str("invalid comparison series layout"));
    }
    if offsets.last().copied().unwrap_or(0) as usize != xs.len()
        || offsets.windows(2).any(|pair| pair[0] > pair[1])
    {
        return Err(JsValue::from_str(
            "comparison offsets do not match point data",
        ));
    }

    let n_rows = offsets.len() - 1;
    let mut all_x = Vec::new();
    for index in 0..xs.len() {
        if xs[index].is_finite() && ys[index].is_finite() {
            all_x.push(xs[index]);
        }
    }
    if all_x.is_empty() {
        let empty_rows = vec![0.0; n_rows];
        return Ok(pack_rebin(
            f64::NAN,
            f64::NAN,
            f64::NAN,
            f64::NAN,
            f64::NAN,
            0,
            0,
            n_rows,
            0,
            0,
            &[],
            &[],
            &[],
            &empty_rows,
            &empty_rows,
        ));
    }

    all_x.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let data_min_x = all_x[0];
    let data_max_x = all_x[all_x.len() - 1];
    let mut min_gap = f64::INFINITY;
    let mut unique = 1usize;
    let mut previous = all_x[0];
    for &value in all_x.iter().skip(1) {
        if value == previous {
            continue;
        }
        unique += 1;
        let gap = value - previous;
        if gap > 0.0 && gap < min_gap {
            min_gap = gap;
        }
        previous = value;
    }
    let min_gap_value = if min_gap.is_finite() {
        min_gap
    } else {
        f64::NAN
    };
    let data_span = data_max_x - data_min_x;
    let auto_width = if min_gap.is_finite() {
        2.0 * min_gap
    } else if data_span > 0.0 {
        data_span
    } else {
        1.0
    };
    let min_x = if requested_min_x.is_finite() {
        requested_min_x
    } else {
        data_min_x
    };
    let max_x = if requested_max_x.is_finite() {
        requested_max_x
    } else {
        data_max_x
    };
    let span = max_x - min_x;
    let initial_width = if requested_width.is_finite() && requested_width > 0.0 {
        requested_width
    } else {
        auto_width
    };
    let points = all_x.len();
    if !(max_x > min_x) {
        let empty_rows = vec![0.0; n_rows];
        return Ok(pack_rebin(
            min_x,
            max_x,
            min_gap_value,
            auto_width,
            initial_width,
            points,
            unique,
            n_rows,
            0,
            0,
            &[],
            &[],
            &[],
            &empty_rows,
            &empty_rows,
        ));
    }

    let requested_bins = (((span / initial_width) - 1e-12).ceil() as usize).max(1);
    let n_bins = requested_bins.min(MAX_BINS);
    let bin_width = if requested_bins > MAX_BINS {
        span / n_bins as f64
    } else {
        initial_width
    };
    let mut centers = vec![0.0; n_bins];
    for (bin, center) in centers.iter_mut().enumerate() {
        *center = min_x + (bin as f64 + 0.5) * bin_width;
    }
    let matrix_len = n_rows
        .checked_mul(n_bins)
        .ok_or_else(|| JsValue::from_str("comparison matrix is too large"))?;
    let mut raw_rows = vec![0.0; matrix_len];
    let mut sums = vec![0.0; n_rows];
    for row in 0..n_rows {
        let start = offsets[row] as usize;
        let end = offsets[row + 1] as usize;
        for index in start..end {
            let x = xs[index];
            let y = ys[index];
            if !x.is_finite() || !y.is_finite() || x < min_x || x > max_x {
                continue;
            }
            let bin = (((x - min_x) / bin_width).floor() as usize).min(n_bins - 1);
            raw_rows[row * n_bins + bin] += y;
            sums[row] += y;
        }
    }
    let mut rows = vec![0.0; matrix_len];
    let mut row_sums = vec![0.0; n_rows];
    for row in 0..n_rows {
        let start = row * n_bins;
        let total: f64 = raw_rows[start..start + n_bins].iter().sum();
        row_sums[row] = total;
        if total > 0.0 {
            for bin in 0..n_bins {
                rows[start + bin] = raw_rows[start + bin] / total;
            }
        }
    }
    Ok(pack_rebin(
        min_x,
        max_x,
        min_gap_value,
        auto_width,
        bin_width,
        points,
        unique,
        n_rows,
        n_bins,
        requested_bins,
        &centers,
        &raw_rows,
        &rows,
        &sums,
        &row_sums,
    ))
}

fn pack_rebin(
    min_x: f64,
    max_x: f64,
    min_gap: f64,
    auto_width: f64,
    bin_width: f64,
    points: usize,
    unique: usize,
    n_rows: usize,
    n_bins: usize,
    requested_bins: usize,
    centers: &[f64],
    raw_rows: &[f64],
    rows: &[f64],
    sums: &[f64],
    row_sums: &[f64],
) -> Vec<f64> {
    let mut result = Vec::with_capacity(
        10 + centers.len() + raw_rows.len() + rows.len() + sums.len() + row_sums.len(),
    );
    result.extend_from_slice(&[
        min_x,
        max_x,
        min_gap,
        auto_width,
        bin_width,
        points as f64,
        unique as f64,
        n_rows as f64,
        n_bins as f64,
        requested_bins as f64,
    ]);
    result.extend_from_slice(centers);
    result.extend_from_slice(raw_rows);
    result.extend_from_slice(rows);
    result.extend_from_slice(sums);
    result.extend_from_slice(row_sums);
    result
}

#[wasm_bindgen]
pub fn comparison_barycentric(
    rows: &[f64],
    n_rows: usize,
    n_cols: usize,
) -> Result<Vec<f64>, JsValue> {
    if rows.len() != n_rows.saturating_mul(n_cols) {
        return Err(JsValue::from_str("invalid barycentric matrix dimensions"));
    }
    let mut result = Vec::with_capacity(2 * (n_rows + n_cols));
    let two_pi = 2.0 * std::f64::consts::PI;
    // Precompute the unit-circle coordinates once: the projection then only
    // accumulates weight * table[bin] instead of recomputing n_rows * n_cols trig calls.
    let mut cosines = vec![0.0; n_cols];
    let mut sines = vec![0.0; n_cols];
    for bin in 0..n_cols {
        let theta = two_pi * bin as f64 / n_cols as f64;
        cosines[bin] = theta.cos();
        sines[bin] = theta.sin();
    }
    for row in 0..n_rows {
        let start = row * n_cols;
        let values = &rows[start..start + n_cols];
        let total: f64 = values.iter().sum();
        let mut x = 0.0;
        let mut y = 0.0;
        if total > 0.0 {
            for (bin, value) in values.iter().enumerate() {
                if *value == 0.0 {
                    continue;
                }
                let weight = value / total;
                x += weight * cosines[bin];
                y += weight * sines[bin];
            }
        }
        result.extend_from_slice(&[x, y]);
    }
    for bin in 0..n_cols {
        result.extend_from_slice(&[cosines[bin], sines[bin]]);
    }
    Ok(result)
}

#[wasm_bindgen]
pub fn comparison_pairwise(
    rows: &[f64],
    n_rows: usize,
    n_cols: usize,
    metric: u32,
) -> Result<Vec<f64>, JsValue> {
    if rows.len() != n_rows.saturating_mul(n_cols) || metric > 3 {
        return Err(JsValue::from_str("invalid pairwise comparison input"));
    }
    let matrix_len = n_rows
        .checked_mul(n_rows)
        .ok_or_else(|| JsValue::from_str("pairwise matrix is too large"))?;
    let mut distances = vec![0.0; matrix_len];
    let mut similarities = vec![0.0; matrix_len];
    // Method: fold per-profile work outside the O(n^2) pair loop.
    // - cosine: precompute each row norm once, so a pair only needs its dot product
    //   (3x fewer multiply-adds than recomputing both norms for every pair);
    // - Hellinger: precompute sqrt(max(0, x)) once per entry, so a pair only needs
    //   the squared differences (no sqrt in the inner pair loop).
    let norms = if metric == 0 {
        let mut values = vec![0.0; n_rows];
        for row in 0..n_rows {
            let start = row * n_cols;
            let mut sum = 0.0;
            for index in 0..n_cols {
                let value = rows[start + index];
                sum += value * value;
            }
            values[row] = sum.sqrt();
        }
        values
    } else {
        Vec::new()
    };
    let sqrt_rows = if metric == 2 {
        rows.iter().map(|value| value.max(0.0).sqrt()).collect()
    } else {
        Vec::new()
    };
    if metric == 0 {
        // Blocked (tiled) cosine Gram: accumulate a 4x4 tile of dot products
        // while streaming each bin once. Every pair still sums bins in ascending
        // order, but row/bins data is reused across 16 pairs, cutting the
        // memory traffic that dominated the naive pair loop.
        const BLOCK: usize = 4;
        let mut i0 = 0usize;
        while i0 < n_rows {
            let i1 = (i0 + BLOCK).min(n_rows);
            let mut j0 = i0;
            while j0 < n_rows {
                let j1 = (j0 + BLOCK).min(n_rows);
                let mut acc = [[0.0f64; BLOCK]; BLOCK];
                for bin in 0..n_cols {
                    let mut a = [0.0f64; BLOCK];
                    let mut b = [0.0f64; BLOCK];
                    for p in 0..(i1 - i0) {
                        a[p] = rows[(i0 + p) * n_cols + bin];
                    }
                    for q in 0..(j1 - j0) {
                        b[q] = rows[(j0 + q) * n_cols + bin];
                    }
                    for p in 0..(i1 - i0) {
                        for q in 0..(j1 - j0) {
                            acc[p][q] += a[p] * b[q];
                        }
                    }
                }
                for p in 0..(i1 - i0) {
                    let left = i0 + p;
                    for q in 0..(j1 - j0) {
                        let right = j0 + q;
                        if right <= left {
                            continue;
                        }
                        let dot = acc[p][q];
                        let distance = if !(norms[left] > 0.0) || !(norms[right] > 0.0) {
                            1.0
                        } else {
                            1.0 - dot / (norms[left] * norms[right])
                        };
                        let similarity = similarity_from_distance(distance, 0);
                        distances[left * n_rows + right] = distance;
                        distances[right * n_rows + left] = distance;
                        similarities[left * n_rows + right] = similarity;
                        similarities[right * n_rows + left] = similarity;
                    }
                }
                j0 += BLOCK;
            }
            i0 += BLOCK;
        }
        for index in 0..n_rows {
            similarities[index * n_rows + index] = 1.0;
        }
        let mut result = distances;
        result.extend(similarities);
        return Ok(result);
    }
    for left in 0..n_rows {
        for right in left + 1..n_rows {
            let left_start = left * n_cols;
            let right_start = right * n_cols;
            let distance = match metric {
                2 => {
                    let mut total = 0.0;
                    for bin in 0..n_cols {
                        let difference =
                            sqrt_rows[left_start + bin] - sqrt_rows[right_start + bin];
                        total += difference * difference;
                    }
                    (0.5 * total).sqrt()
                }
                _ => pair_distance(
                    &rows[left_start..left_start + n_cols],
                    &rows[right_start..right_start + n_cols],
                    metric,
                ),
            };
            let similarity = similarity_from_distance(distance, metric);
            distances[left * n_rows + right] = distance;
            distances[right * n_rows + left] = distance;
            similarities[left * n_rows + right] = similarity;
            similarities[right * n_rows + left] = similarity;
        }
        similarities[left * n_rows + left] = 1.0;
    }
    let mut result = distances;
    result.extend(similarities);
    Ok(result)
}

fn pair_distance(a: &[f64], b: &[f64], metric: u32) -> f64 {
    match metric {
        0 => {
            let mut dot = 0.0;
            let mut norm_a = 0.0;
            let mut norm_b = 0.0;
            for index in 0..a.len() {
                dot += a[index] * b[index];
                norm_a += a[index] * a[index];
                norm_b += b[index] * b[index];
            }
            if !(norm_a > 0.0) || !(norm_b > 0.0) {
                1.0
            } else {
                1.0 - dot / (norm_a * norm_b).sqrt()
            }
        }
        1 => {
            let mut difference = 0.0;
            let mut total = 0.0;
            for index in 0..a.len() {
                difference += (a[index] - b[index]).abs();
                total += (a[index] + b[index]).abs();
            }
            if total > 0.0 {
                difference / total
            } else {
                0.0
            }
        }
        2 => {
            let mut total = 0.0;
            for index in 0..a.len() {
                let difference = a[index].max(0.0).sqrt() - b[index].max(0.0).sqrt();
                total += difference * difference;
            }
            (0.5 * total).sqrt()
        }
        _ => {
            let mut total = 0.0;
            for index in 0..a.len() {
                let difference = a[index] - b[index];
                total += difference * difference;
            }
            total.sqrt()
        }
    }
}

fn similarity_from_distance(distance: f64, metric: u32) -> f64 {
    match metric {
        0 => (1.0 - distance).max(-1.0).min(1.0),
        3 => 1.0 / (1.0 + distance.max(0.0)),
        _ => (1.0 - distance).max(0.0),
    }
}

#[wasm_bindgen]
pub fn comparison_agglomerative(
    distances: &[f64],
    n: usize,
    linkage: u32,
) -> Result<Vec<f64>, JsValue> {
    if distances.len() != n.saturating_mul(n) || linkage > 2 {
        return Err(JsValue::from_str("invalid agglomerative clustering input"));
    }
    if n < 2 {
        return Ok(Vec::new());
    }
    // Method: nearest-neighbor chain (NNC) agglomeration.
    // Average, complete and single linkage are "reducible": a mutual nearest
    // neighbour pair can always be merged without changing the resulting
    // hierarchy, so we walk a chain of nearest neighbours instead of scanning
    // all active pairs at every merge. Distances live in the reused n x n
    // matrix; each slot caches its nearest neighbour and only cached pointers
    // to a merged slot are invalidated. This replaces the old O(n^3) global
    // minimum scan + HashMap lookups with O(n^2) distance updates.
    let mut d = distances.to_vec();
    let mut alive = vec![true; n];
    let mut actual: Vec<usize> = (0..n).collect();
    let mut sizes = vec![1.0f64; n];
    let mut nn = vec![0usize; n];
    let mut nn_valid = vec![false; n];
    let mut active_count = n;
    let mut merges = Vec::with_capacity((n - 1) * 4);
    let mut merge_index = 0usize;
    let mut stack: Vec<usize> = Vec::new();
    while active_count > 1 {
        let mut start = 0usize;
        while start < n && !alive[start] {
            start += 1;
        }
        stack.clear();
        stack.push(start);
        while active_count > 1 {
            let a = *stack.last().unwrap();
            let b = match nearest_slot(a, n, &alive, &d, &mut nn, &mut nn_valid) {
                Some(value) => value,
                None => {
                    stack.pop();
                    if stack.is_empty() {
                        break;
                    }
                    continue;
                }
            };
            if stack.len() >= 2 && stack[stack.len() - 2] == b {
                stack.pop();
                stack.pop();
                let left_actual = actual[b];
                let right_actual = actual[a];
                let height = d[b * n + a];
                let size_b = sizes[b];
                let size_a = sizes[a];
                let new_size = size_b + size_a;
                let new_id = n + merge_index;
                merges.extend_from_slice(&[
                    left_actual.min(right_actual) as f64,
                    left_actual.max(right_actual) as f64,
                    height,
                    new_size,
                ]);
                merge_index += 1;
                for other in 0..n {
                    if other == b || other == a || !alive[other] {
                        continue;
                    }
                    let dl = d[b * n + other];
                    let dr = d[a * n + other];
                    let value = match linkage {
                        1 => dl.max(dr),
                        2 => dl.min(dr),
                        _ => (dl * size_b + dr * size_a) / new_size,
                    };
                    d[b * n + other] = value;
                    d[other * n + b] = value;
                }
                for other in 0..n {
                    if !alive[other] {
                        continue;
                    }
                    if other == b || (nn_valid[other] && (nn[other] == a || nn[other] == b)) {
                        nn_valid[other] = false;
                    }
                }
                alive[a] = false;
                actual[b] = new_id;
                sizes[b] = new_size;
                nn_valid[b] = false;
                active_count -= 1;
                if stack.is_empty() {
                    break;
                }
            } else {
                stack.push(b);
            }
        }
    }
    Ok(merges)
}

fn nearest_slot(
    slot: usize,
    n: usize,
    alive: &[bool],
    d: &[f64],
    nn: &mut [usize],
    nn_valid: &mut [bool],
) -> Option<usize> {
    if nn_valid[slot] {
        let cached = nn[slot];
        return if alive[cached] { Some(cached) } else { None };
    }
    let row = slot * n;
    let mut best = usize::MAX;
    let mut best_distance = f64::INFINITY;
    for other in 0..n {
        if other == slot || !alive[other] {
            continue;
        }
        let value = d[row + other];
        if best == usize::MAX || value < best_distance {
            best = other;
            best_distance = value;
        }
    }
    if best == usize::MAX {
        None
    } else {
        nn[slot] = best;
        nn_valid[slot] = true;
        Some(best)
    }
}

#[wasm_bindgen]
pub fn comparison_pca(
    data: &[f64],
    n_samples: usize,
    n_features: usize,
    n_components: usize,
    standardize: bool,
) -> Result<Vec<f64>, JsValue> {
    let expected_len = n_samples
        .checked_mul(n_features)
        .ok_or_else(|| JsValue::from_str("PCA matrix is too large"))?;
    if n_samples == 0 || n_features == 0 || data.len() != expected_len {
        return Err(JsValue::from_str("invalid PCA matrix dimensions"));
    }
    if data.iter().any(|value| !value.is_finite()) {
        return Err(JsValue::from_str("PCA data contains non-finite values"));
    }
    let k = n_components.max(1).min(n_samples).min(n_features);
    let mut means = vec![0.0; n_features];
    for sample in 0..n_samples {
        for feature in 0..n_features {
            means[feature] += data[sample * n_features + feature];
        }
    }
    for mean in means.iter_mut() {
        *mean /= n_samples as f64;
    }
    let mut stds = vec![1.0; n_features];
    if standardize && n_samples > 1 {
        for feature in 0..n_features {
            let mut sum = 0.0;
            for sample in 0..n_samples {
                let difference = data[sample * n_features + feature] - means[feature];
                sum += difference * difference;
            }
            let std = (sum / (n_samples - 1) as f64).sqrt();
            if std.is_finite() && std > 0.0 {
                stds[feature] = std;
            }
        }
    }
    let mut centered = vec![0.0; expected_len];
    let mut total_variance = 0.0;
    for sample in 0..n_samples {
        for feature in 0..n_features {
            let value = (data[sample * n_features + feature] - means[feature]) / stds[feature];
            centered[sample * n_features + feature] = value;
            total_variance += value * value;
        }
    }
    total_variance = if n_samples > 1 {
        total_variance / (n_samples - 1) as f64
    } else {
        0.0
    };
    let mut scores = vec![0.0; n_samples * k];
    let mut components = vec![0.0; n_features * k];
    let mut explained = vec![0.0; k];
    if n_samples > 1 && total_variance > 0.0 {
        // Method: full Jacobi eigendecomposition is exact but O(dim^3); it is
        // kept only for small dimensions (<= 64). Larger problems use Lanczos
        // on the implicit covariance/Gram operator: every matvec only applies
        // X or X^T (O(n * features)), with full reorthogonalization, and the
        // eigensolve is reduced to a tiny tridiagonal Jacobi problem. This
        // yields the leading k components without forming or rotating the
        // n x n covariance/Gram matrix.
        const JACOBI_DIM_LIMIT: usize = 64;
        if n_features <= n_samples {
            if n_features <= JACOBI_DIM_LIMIT {
                let mut covariance = vec![0.0; n_features * n_features];
                for left in 0..n_features {
                    for right in left..n_features {
                        let mut sum = 0.0;
                        for sample in 0..n_samples {
                            sum += centered[sample * n_features + left]
                                * centered[sample * n_features + right];
                        }
                        let value = sum / (n_samples - 1) as f64;
                        covariance[left * n_features + right] = value;
                        covariance[right * n_features + left] = value;
                    }
                }
                let eigen = jacobi_eigen_symmetric(&covariance, n_features);
                for component in 0..k {
                    let mut max_index = 0;
                    let mut max_abs = 0.0;
                    for feature in 0..n_features {
                        let value = eigen.vectors[feature * n_features + component];
                        if value.abs() > max_abs {
                            max_abs = value.abs();
                            max_index = feature;
                        }
                    }
                    let sign = if eigen.vectors[max_index * n_features + component] < 0.0 {
                        -1.0
                    } else {
                        1.0
                    };
                    explained[component] = eigen.values[component].max(0.0);
                    for feature in 0..n_features {
                        let loading = sign * eigen.vectors[feature * n_features + component];
                        components[feature * k + component] = loading;
                        for sample in 0..n_samples {
                            scores[sample * k + component] +=
                                centered[sample * n_features + feature] * loading;
                        }
                    }
                }
            } else {
                let mut scratch = vec![0.0; n_samples];
                let scale = (n_samples - 1) as f64;
                let mut multiply = |vector: &[f64], out: &mut [f64]| {
                    for sample in 0..n_samples {
                        let row = sample * n_features;
                        let mut sum = 0.0;
                        for feature in 0..n_features {
                            sum += centered[row + feature] * vector[feature];
                        }
                        scratch[sample] = sum;
                    }
                    for feature in 0..n_features {
                        out[feature] = 0.0;
                    }
                    for sample in 0..n_samples {
                        let coefficient = scratch[sample];
                        let row = sample * n_features;
                        for feature in 0..n_features {
                            out[feature] += centered[row + feature] * coefficient;
                        }
                    }
                    for feature in 0..n_features {
                        out[feature] /= scale;
                    }
                };
                let (top_values, top_vectors) = lanczos_top_eigen(n_features, k, &mut multiply);
                for component in 0..k {
                    let base = component * n_features;
                    let lambda = top_values[component].max(0.0);
                    explained[component] = lambda;
                    let mut max_index = 0;
                    let mut max_abs = 0.0;
                    for feature in 0..n_features {
                        let value = top_vectors[base + feature];
                        if value.abs() > max_abs {
                            max_abs = value.abs();
                            max_index = feature;
                        }
                    }
                    let sign = if top_vectors[base + max_index] < 0.0 {
                        -1.0
                    } else {
                        1.0
                    };
                    for feature in 0..n_features {
                        components[feature * k + component] = sign * top_vectors[base + feature];
                    }
                    for sample in 0..n_samples {
                        let row = sample * n_features;
                        let mut sum = 0.0;
                        for feature in 0..n_features {
                            sum += centered[row + feature] * (sign * top_vectors[base + feature]);
                        }
                        scores[sample * k + component] = sum;
                    }
                }
            }
        } else if n_samples <= JACOBI_DIM_LIMIT {
            let mut gram = vec![0.0; n_samples * n_samples];
            for left in 0..n_samples {
                for right in left..n_samples {
                    let mut sum = 0.0;
                    for feature in 0..n_features {
                        sum += centered[left * n_features + feature]
                            * centered[right * n_features + feature];
                    }
                    let value = sum / (n_samples - 1) as f64;
                    gram[left * n_samples + right] = value;
                    gram[right * n_samples + left] = value;
                }
            }
            let eigen = jacobi_eigen_symmetric(&gram, n_samples);
            for component in 0..k {
                let lambda = eigen.values[component].max(0.0);
                explained[component] = lambda;
                let mu = lambda * (n_samples - 1) as f64;
                let sqrt_mu = mu.max(0.0).sqrt();
                let mut loading = vec![0.0; n_features];
                let mut max_index = 0;
                let mut max_abs = 0.0;
                if sqrt_mu > 1e-15 {
                    for feature in 0..n_features {
                        let mut sum = 0.0;
                        for sample in 0..n_samples {
                            sum += centered[sample * n_features + feature]
                                * eigen.vectors[sample * n_samples + component];
                        }
                        loading[feature] = sum / sqrt_mu;
                        if loading[feature].abs() > max_abs {
                            max_abs = loading[feature].abs();
                            max_index = feature;
                        }
                    }
                }
                let sign = if loading[max_index] < 0.0 { -1.0 } else { 1.0 };
                for feature in 0..n_features {
                    components[feature * k + component] = sign * loading[feature];
                }
                for sample in 0..n_samples {
                    scores[sample * k + component] =
                        sign * sqrt_mu * eigen.vectors[sample * n_samples + component];
                }
            }
        } else {
            let mut scratch = vec![0.0; n_features];
            let scale = (n_samples - 1) as f64;
            let mut multiply = |vector: &[f64], out: &mut [f64]| {
                for feature in 0..n_features {
                    scratch[feature] = 0.0;
                }
                for sample in 0..n_samples {
                    let coefficient = vector[sample];
                    let row = sample * n_features;
                    for feature in 0..n_features {
                        scratch[feature] += centered[row + feature] * coefficient;
                    }
                }
                for sample in 0..n_samples {
                    let row = sample * n_features;
                    let mut sum = 0.0;
                    for feature in 0..n_features {
                        sum += centered[row + feature] * scratch[feature];
                    }
                    out[sample] = sum / scale;
                }
            };
            let (top_values, top_vectors) = lanczos_top_eigen(n_samples, k, &mut multiply);
            for component in 0..k {
                let base = component * n_samples;
                let lambda = top_values[component].max(0.0);
                explained[component] = lambda;
                let mu = lambda * (n_samples - 1) as f64;
                let sqrt_mu = mu.max(0.0).sqrt();
                let mut loading = vec![0.0; n_features];
                let mut max_index = 0;
                let mut max_abs = 0.0;
                if sqrt_mu > 1e-15 {
                    for feature in 0..n_features {
                        let mut sum = 0.0;
                        for sample in 0..n_samples {
                            sum += centered[sample * n_features + feature]
                                * top_vectors[base + sample];
                        }
                        loading[feature] = sum / sqrt_mu;
                        if loading[feature].abs() > max_abs {
                            max_abs = loading[feature].abs();
                            max_index = feature;
                        }
                    }
                }
                let sign = if loading[max_index] < 0.0 { -1.0 } else { 1.0 };
                for feature in 0..n_features {
                    components[feature * k + component] = sign * loading[feature];
                }
                for sample in 0..n_samples {
                    scores[sample * k + component] = sign * sqrt_mu * top_vectors[base + sample];
                }
            }
        }
    }
    let explained_ratio: Vec<f64> = explained
        .iter()
        .map(|value| {
            if total_variance > 0.0 {
                value / total_variance
            } else {
                0.0
            }
        })
        .collect();
    let mut result = Vec::with_capacity(
        5 + scores.len() + components.len() + explained.len() * 2 + means.len() + stds.len(),
    );
    result.extend_from_slice(&[
        n_samples as f64,
        n_features as f64,
        k as f64,
        total_variance,
    ]);
    result.extend(scores);
    result.extend(components);
    result.extend(explained);
    result.extend(explained_ratio);
    result.extend(means);
    result.extend(stds);
    Ok(result)
}

struct Eigen {
    values: Vec<f64>,
    vectors: Vec<f64>,
}

fn jacobi_eigen_symmetric(matrix: &[f64], n: usize) -> Eigen {
    let mut a = matrix.to_vec();
    let mut vectors = vec![0.0; n * n];
    for index in 0..n {
        vectors[index * n + index] = 1.0;
    }
    let max_sweeps = 30usize.max(8 * n);
    for _ in 0..max_sweeps {
        let mut off = 0.0;
        for p in 0..n {
            for q in p + 1..n {
                let value = a[p * n + q];
                off += value * value;
            }
        }
        if off <= 1e-24 {
            break;
        }
        for p in 0..n {
            for q in p + 1..n {
                let apq = a[p * n + q];
                if apq.abs() <= 1e-18 {
                    continue;
                }
                let theta = 0.5 * (2.0 * apq).atan2(a[q * n + q] - a[p * n + p]);
                let cosine = theta.cos();
                let sine = theta.sin();
                for k in 0..n {
                    let akp = a[k * n + p];
                    let akq = a[k * n + q];
                    a[k * n + p] = cosine * akp - sine * akq;
                    a[k * n + q] = sine * akp + cosine * akq;
                }
                for k in 0..n {
                    let apk = a[p * n + k];
                    let aqk = a[q * n + k];
                    a[p * n + k] = cosine * apk - sine * aqk;
                    a[q * n + k] = sine * apk + cosine * aqk;
                }
                for k in 0..n {
                    let vkp = vectors[k * n + p];
                    let vkq = vectors[k * n + q];
                    vectors[k * n + p] = cosine * vkp - sine * vkq;
                    vectors[k * n + q] = sine * vkp + cosine * vkq;
                }
            }
        }
    }
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|left, right| {
        a[right * n + right]
            .partial_cmp(&a[left * n + left])
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut values = vec![0.0; n];
    let mut sorted_vectors = vec![0.0; n * n];
    for (component, source) in order.into_iter().enumerate() {
        values[component] = a[source * n + source];
        for row in 0..n {
            sorted_vectors[row * n + component] = vectors[row * n + source];
        }
    }
    Eigen {
        values,
        vectors: sorted_vectors,
    }
}

fn lanczos_top_eigen<F: FnMut(&[f64], &mut [f64])>(
    dim: usize,
    k: usize,
    multiply: &mut F,
) -> (Vec<f64>, Vec<f64>) {
    if dim == 0 || k == 0 {
        return (vec![0.0; k], vec![0.0; k * dim]);
    }
    let steps = dim.min((8 * k).max(48));
    let mut basis = vec![0.0; steps * dim];
    let mut state: u32 = 0x1234_5678;
    let mut norm_squared = 0.0;
    for index in 0..dim {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let value = (state as f64 + 0.5) / 4294967296.0 - 0.5;
        basis[index] = value;
        norm_squared += value * value;
    }
    let norm = norm_squared.sqrt();
    if norm > 0.0 {
        for index in 0..dim {
            basis[index] /= norm;
        }
    } else {
        basis[0] = 1.0;
    }
    let mut diagonal = vec![0.0; steps];
    let mut off_diagonal = vec![0.0; steps];
    let mut used = 0usize;
    let mut w = vec![0.0; dim];
    for step in 0..steps {
        multiply(&basis[step * dim..(step + 1) * dim], &mut w);
        let mut alpha = 0.0;
        for index in 0..dim {
            alpha += basis[step * dim + index] * w[index];
        }
        diagonal[step] = alpha;
        used = step + 1;
        for index in 0..dim {
            w[index] -= alpha * basis[step * dim + index];
        }
        for _ in 0..2 {
            for previous in 0..=step {
                let mut coefficient = 0.0;
                for index in 0..dim {
                    coefficient += basis[previous * dim + index] * w[index];
                }
                for index in 0..dim {
                    w[index] -= coefficient * basis[previous * dim + index];
                }
            }
        }
        let mut beta_squared = 0.0;
        for index in 0..dim {
            beta_squared += w[index] * w[index];
        }
        let beta = beta_squared.sqrt();
        if beta <= 1e-12 {
            off_diagonal[step] = 0.0;
            break;
        }
        if step + 1 >= steps {
            break;
        }
        off_diagonal[step] = beta;
        let inverse = 1.0 / beta;
        for index in 0..dim {
            basis[(step + 1) * dim + index] = w[index] * inverse;
        }
    }
    let size = used;
    let mut tridiagonal = vec![0.0; size * size];
    for row in 0..size {
        tridiagonal[row * size + row] = diagonal[row];
        if row + 1 < size {
            let value = off_diagonal[row];
            tridiagonal[row * size + row + 1] = value;
            tridiagonal[(row + 1) * size + row] = value;
        }
    }
    let eigen = jacobi_eigen_symmetric(&tridiagonal, size);
    let count = k.min(size);
    let mut values = vec![0.0; k];
    let mut vectors = vec![0.0; k * dim];
    for component in 0..count {
        values[component] = eigen.values[component];
        let base = component * dim;
        for row in 0..size {
            let coefficient = eigen.vectors[row * size + component];
            for index in 0..dim {
                vectors[base + index] += coefficient * basis[row * dim + index];
            }
        }
    }
    (values, vectors)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rebin_reports_shared_grid_and_normalized_rows() {
        let flat = comparison_rebin(
            &[0.0, 1.0, 2.0, 0.0, 1.0, 2.0],
            &[1.0, 2.0, 3.0, 10.0, 0.0, 0.0],
            &[0, 3, 6],
            1.0,
            f64::NAN,
            f64::NAN,
        )
        .unwrap();
        assert_eq!(flat[0], 0.0);
        assert_eq!(flat[1], 2.0);
        assert_eq!(flat[8], 2.0);
        assert_eq!(&flat[10..12], &[0.5, 1.5]);
        assert_eq!(&flat[16..20], &[1.0 / 6.0, 5.0 / 6.0, 1.0, 0.0]);
        assert_eq!(&flat[20..22], &[6.0, 10.0]);
        assert_eq!(&flat[22..24], &[6.0, 10.0]);
    }

    #[test]
    fn rebin_respects_requested_x_bounds() {
        let flat = comparison_rebin(
            &[0.0, 1.0, 2.0, 0.0, 1.0, 2.0],
            &[1.0, 2.0, 3.0, 10.0, 0.0, 0.0],
            &[0, 3, 6],
            0.5,
            0.5,
            1.5,
        )
        .unwrap();
        assert_eq!(flat[0], 0.5);
        assert_eq!(flat[1], 1.5);
        assert_eq!(flat[8], 2.0);
        assert_eq!(&flat[16..20], &[0.0, 1.0, 0.0, 0.0]);
    }

    #[test]
    fn pairwise_metrics_and_barycentric_projection_match_the_js_contract() {
        let rows = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
        let pairwise = comparison_pairwise(&rows, 2, 3, 0).unwrap();
        assert_eq!(pairwise[1], 1.0);
        assert_eq!(pairwise[2], 1.0);
        assert_eq!(pairwise[3], 0.0);
        assert_eq!(pairwise[4], 1.0);
        assert_eq!(pairwise[7], 1.0);

        let barycentric = comparison_barycentric(&rows, 2, 3).unwrap();
        assert!((barycentric[0] - 1.0).abs() < 1e-12);
        assert!(barycentric[1].abs() < 1e-12);
        assert!((barycentric[2] + 0.5).abs() < 1e-12);
        assert!((barycentric[3] + 3.0_f64.sqrt() / 2.0).abs() < 1e-12);
        assert!(
            (barycentric[4] * barycentric[4] + barycentric[5] * barycentric[5] - 1.0).abs() < 1e-12
        );
    }

    #[test]
    fn agglomerative_average_linkage_emits_deterministic_merge_rows() {
        let distances = [0.0, 0.1, 0.9, 0.1, 0.0, 0.8, 0.9, 0.8, 0.0];
        let merges = comparison_agglomerative(&distances, 3, 0).unwrap();
        assert_eq!(&merges[0..4], &[0.0, 1.0, 0.1, 2.0]);
        assert_eq!(&merges[4..6], &[2.0, 3.0]);
        assert!((merges[6] - 0.85).abs() < 1e-12);
        assert_eq!(merges[7], 3.0);
    }

    #[test]
    fn pca_covariance_and_dual_branches_return_scores_loadings_and_variance() {
        let narrow = [-2.0, 0.0, 2.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let direct = comparison_pca(&narrow, 4, 2, 2, false).unwrap();
        assert_eq!(direct[0], 4.0);
        assert_eq!(direct[2], 2.0);
        assert!((direct[18] - 1.0).abs() < 1e-10);
        assert!((direct[4] + 2.0).abs() < 1e-10);
        assert!((direct[6] - 2.0).abs() < 1e-10);

        let mut wide = vec![0.0; 4 * 40];
        wide[0] = -2.0;
        wide[40] = 2.0;
        let dual = comparison_pca(&wide, 4, 40, 2, false).unwrap();
        assert_eq!(dual[2], 2.0);
        assert!((dual[94] - 1.0).abs() < 1e-10);
        assert!((dual[4] + 2.0).abs() < 1e-10);
        assert!((dual[6] - 2.0).abs() < 1e-10);
    }
}
