//! Chromatography: multiplex scans -> ion map [m/z rows × axis columns], then
//! Hoshen–Kopelman islands on that map.
//!
//! Port of the legacy MainProc.ipf block (ConstruitMap / fieldnoiselvl /
//! diffmass4Max / extractDM / ReconstructionMass / comble / hoshenkopelman),
//! with two deliberate deviations, both documented where they happen:
//!   - the m/z axis is built by the legacy quadratic spacing law dm = C·m² when
//!     the chosen spectrum gives enough consecutive diffs, else by a uniform
//!     spacing (the legacy code had no fallback and produced NaNs);
//!   - island statistics are intensity-weighted centroids/spreads in axis
//!     units, not index averages.
//!
//! Layouts are flat f64 arrays with an 8-value header, same contract as
//! scripts/chromato.js (the pure-JS twin) and proven byte-for-byte by
//! scripts/chromatoParity.test.mjs.

use wasm_bindgen::prelude::*;

pub const CHROMATO_HEADER: usize = 8;

const STATUS_OK: f64 = 0.0;
const STATUS_EMPTY: f64 = 1.0;
const STATUS_NO_SIGNAL: f64 = 2.0;
const STATUS_TOO_LARGE: f64 = 3.0;

const MAX_CELLS: usize = 8_000_000;
const MAX_MASS_ROWS: usize = 500_000;
const FAT_BIN_WIDTH: f64 = 0.1;
const FAT_MAX_BINS: usize = 4096;
const DIFFMASS_STEP: f64 = 10.0;

/// The legacy FAT noise level of one spectrum: the falling edge of the noise
/// mode in the log10-intensity histogram. The legacy Igor code differentiates
/// the histogram and runs FindPeak /N (negative peak) with a threshold of a
/// quarter of the deepest derivative, scanning right to left. Bins below 0.1
/// decade are merged only by the 4096-bin cap, as the legacy histogram had no
/// cap but finite scans never reach it.
fn fat_level(values: &[f64]) -> f64 {
    let mut logs: Vec<f64> = Vec::with_capacity(values.len());
    for &v in values {
        if v.is_finite() && v > 0.0 {
            let l = v.log10();
            if l.is_finite() {
                logs.push(l);
            }
        }
    }
    if logs.is_empty() {
        return f64::NAN;
    }
    let mut min = logs[0];
    let mut max = logs[0];
    for &l in &logs {
        if l < min {
            min = l;
        }
        if l > max {
            max = l;
        }
    }
    if !(max > min) {
        return min;
    }
    // The 1e-9 nudge keeps a value sitting on a bin edge on the same side of
    // it in both languages: log10/pow can differ by an ULP, and without the
    // nudge that ULP moved the FAT mode from one bin to another.
    let span = (max - min) / FAT_BIN_WIDTH;
    let bins = (((span + 1e-9).floor() as usize) + 1).clamp(1, FAT_MAX_BINS);
    let mut hist = vec![0.0f64; bins];
    for &l in &logs {
        let mut index = (((l - min) / FAT_BIN_WIDTH + 1e-9).floor()) as isize;
        if index < 0 {
            index = 0;
        }
        if index as usize >= bins {
            index = bins as isize - 1;
        }
        hist[index as usize] += 1.0;
    }
    if bins < 2 {
        return min;
    }
    let mut derivative = vec![0.0f64; bins - 1];
    let mut deepest = f64::INFINITY;
    let mut deepest_index = 0usize;
    for i in 0..bins - 1 {
        let d = hist[i + 1] - hist[i];
        derivative[i] = d;
        if d < deepest {
            deepest = d;
            deepest_index = i;
        }
    }
    if !deepest.is_finite() || deepest >= 0.0 {
        return min;
    }
    let threshold = deepest / 4.0;
    let mut peak_index: Option<usize> = None;
    for i in (0..derivative.len()).rev() {
        let d = derivative[i];
        if d > threshold {
            continue;
        }
        let left = if i == 0 { f64::INFINITY } else { derivative[i - 1] };
        let right = if i == derivative.len() - 1 {
            f64::INFINITY
        } else {
            derivative[i + 1]
        };
        if d <= left && d <= right {
            peak_index = Some(i);
            break;
        }
    }
    let peak_index = peak_index.unwrap_or(deepest_index);
    min + peak_index as f64 * FAT_BIN_WIDTH
}

/// Automatic noise cut across scans: mean + k·sigma of the per-scan FAT levels
/// in log10 space, turned back into intensity. Returns NaN when nothing can be
/// estimated (the caller keeps its explicit cut then).
fn auto_noise(
    mz: &[f64],
    intensity: &[f64],
    offsets: &[f64],
    n_time: usize,
    sigma: f64,
) -> f64 {
    let mut levels: Vec<f64> = Vec::new();
    for scan in 0..n_time {
        let start = offsets[scan].trunc() as isize;
        let end = offsets[scan + 1].trunc() as isize;
        if start < 0 || end <= start {
            continue;
        }
        let start = start as usize;
        let end = (end as usize).min(mz.len()).min(intensity.len());
        if end <= start {
            continue;
        }
        let level = fat_level(&intensity[start..end]);
        if level.is_finite() {
            levels.push(level);
        }
    }
    if levels.is_empty() {
        return f64::NAN;
    }
    let mut usable: Vec<f64> = levels.iter().copied().filter(|l| *l > 0.0).collect();
    if usable.is_empty() {
        usable = levels;
    }
    let n = usable.len() as f64;
    let mut sum = 0.0;
    for &v in &usable {
        sum += v;
    }
    let mean = sum / n;
    let mut acc = 0.0;
    for &v in &usable {
        let d = v - mean;
        acc += d * d;
    }
    let variance = acc / n;
    let exponent = mean + sigma * variance.max(0.0).sqrt();
    10f64.powf(exponent)
}

/// Map construction. Output layout:
/// header [nMass, nTime, noiseCut, gridParam, minMass, status, gridMode, nSelected]
/// then massAxis[nMass], timeAxis[nTime], map[nMass*nTime] (row-major, mass-major).
/// gridMode 0 = quadratic (gridParam = C), 1 = linear (gridParam = step).
#[wasm_bindgen]
pub fn chromato_map(
    mz: &[f64],
    intensity: &[f64],
    offsets: &[f64],
    axis: &[f64],
    noise: f64,
    noise_sigma: f64,
    min_mass: f64,
    max_mass: f64,
) -> Vec<f64> {
    let n_time = if offsets.len() >= 2 { offsets.len() - 1 } else { 0 };
    let mut out = vec![0.0f64; CHROMATO_HEADER];
    out[0] = 0.0;
    out[1] = n_time as f64;
    out[4] = min_mass;
    if n_time == 0 || mz.is_empty() || intensity.is_empty() {
        out[5] = STATUS_EMPTY;
        return out;
    }

    let sigma = if noise_sigma.is_finite() && noise_sigma > 0.0 {
        noise_sigma
    } else {
        0.0
    };
    let mut cut = if noise.is_finite() && noise > 0.0 {
        noise
    } else {
        auto_noise(mz, intensity, offsets, n_time, sigma)
    };
    if !cut.is_finite() || cut <= 0.0 {
        cut = f64::MIN_POSITIVE;
    }
    out[2] = cut;

    let upper = if max_mass.is_finite() && max_mass > 0.0 {
        max_mass
    } else {
        f64::INFINITY
    };
    let lower = if min_mass.is_finite() && min_mass > 0.0 {
        min_mass
    } else {
        f64::NEG_INFINITY
    };

    let keep = |value: f64, mass: f64| -> bool {
        value.is_finite()
            && value > cut
            && mass.is_finite()
            && mass >= lower
            && mass <= upper
    };

    // Per-scan count of selected points: the chosen spectrum (legacy
    // Look4Max) is the one that carries the most of them.
    let mut counts = vec![0usize; n_time];
    let mut scans: Vec<(usize, usize)> = Vec::with_capacity(n_time);
    let mut minf = f64::INFINITY;
    let mut selected_total = 0usize;
    for scan in 0..n_time {
        let start = offsets[scan].trunc().max(0.0) as usize;
        let end = offsets[scan + 1].trunc().max(0.0) as usize;
        let end = end.min(mz.len()).min(intensity.len());
        let start = start.min(end);
        scans.push((start, end));
        let mut count = 0usize;
        for i in start..end {
            let m = mz[i];
            let v = intensity[i];
            if keep(v, m) {
                count += 1;
                if m < minf {
                    minf = m;
                }
            }
        }
        counts[scan] = count;
        selected_total += count;
    }
    out[7] = selected_total as f64;
    if selected_total == 0 || !minf.is_finite() {
        out[5] = STATUS_NO_SIGNAL;
        return out;
    }
    let mut chosen = 0usize;
    for scan in 1..n_time {
        if counts[scan] > counts[chosen] {
            chosen = scan;
        }
    }

    // Consecutive m/z diffs of the chosen spectrum, fitted as dm = C·m²
    // (legacy CurveFit poly 3 with H="110": only the quadratic term is free,
    // lower terms held at zero).
    // Legacy diffmass4Max reads the full raw m/z column of the chosen scan,
    // not only the points above the noise cut: the fitted mass grid must keep
    // the instrument's native m/z spacing or sparse peaks collapse into a
    // coarse (blurred) grid.
    let (c_start, c_end) = scans[chosen];
    let mut chosen_masses: Vec<f64> = Vec::with_capacity(counts[chosen]);
    for i in c_start..c_end {
        let m = mz[i];
        if m.is_finite() && m > 0.0 && m >= lower && m <= upper {
            chosen_masses.push(m);
        }
    }
    chosen_masses.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mut pairs: Vec<(f64, f64)> = Vec::new();
    for w in chosen_masses.windows(2) {
        let dm = w[1] - w[0];
        if dm > 0.0 && dm.is_finite() {
            pairs.push((w[0], dm));
        }
    }
    let mut best_in_bin: Vec<(f64, f64)> = Vec::new();
    if !pairs.is_empty() {
        let first = pairs[0].0;
        let mut last_key: isize = isize::MIN;
        for &(m, dm) in &pairs {
            let key = ((m - first) / DIFFMASS_STEP).floor() as isize;
            if key != last_key {
                best_in_bin.push((m, dm));
                last_key = key;
            } else if let Some(last) = best_in_bin.last_mut() {
                if dm < last.1 {
                    *last = (m, dm);
                }
            }
        }
    }

    let quad_c = if best_in_bin.len() >= 2 {
        let mut num = 0.0;
        let mut den = 0.0;
        for &(m, dm) in &best_in_bin {
            let m2 = m * m;
            num += dm * m2;
            den += m2 * m2;
        }
        if den > 0.0 && num / den > 0.0 && (num / den).is_finite() {
            num / den
        } else {
            f64::NAN
        }
    } else {
        f64::NAN
    };

    let (grid_mode, grid_param) = if quad_c.is_finite() && quad_c > 0.0 {
        (0.0, quad_c)
    } else {
        // Fallback: uniform spacing. Median of the chosen spectrum diffs, or
        // the smallest positive gap between any two selected masses.
        let mut step = median_diff(&pairs);
        if !(step.is_finite() && step > 0.0) {
            step = 1.0;
        }
        (1.0, step)
    };
    out[3] = grid_param;
    out[4] = minf;
    out[6] = grid_mode;

    let index_of = |m: f64| -> f64 {
        if grid_mode == 0.0 {
            (1.0 / minf - 1.0 / m) / grid_param
        } else {
            (m - minf) / grid_param
        }
    };
    let mass_of = |idx: f64| -> f64 {
        if grid_mode == 0.0 {
            let denominator = 1.0 / minf - grid_param * idx;
            if denominator > 0.0 {
                1.0 / denominator
            } else {
                f64::NAN
            }
        } else {
            minf + grid_param * idx
        }
    };

    // Legacy ReconstructionMass keeps only the grid rows actually hit plus one
    // empty bridge row after each gap: a native-spacing quadratic grid spans
    // orders of magnitude more empty indices than points.
    let mut occupied: Vec<i64> = Vec::new();
    for &(start, end) in &scans {
        for i in start..end {
            if keep(intensity[i], mz[i]) {
                let raw = index_of(mz[i]);
                if raw.is_finite() && raw >= 0.0 {
                    occupied.push((raw + 0.5).floor() as i64);
                }
            }
        }
    }
    if occupied.is_empty() {
        out[5] = STATUS_NO_SIGNAL;
        return out;
    }
    occupied.sort_unstable();
    let mut rows: Vec<i64> = Vec::with_capacity(occupied.len());
    for &k in &occupied {
        if let Some(&previous) = rows.last() {
            if k == previous {
                continue;
            }
            if k > previous + 1 {
                rows.push(previous + 1);
            }
        }
        rows.push(k);
    }
    let n_mass = rows.len();
    if n_mass > MAX_MASS_ROWS
        || (n_mass as u128) * (n_time as u128) > MAX_CELLS as u128
    {
        out[5] = STATUS_TOO_LARGE;
        return out;
    }
    let mut row_by_k: std::collections::HashMap<i64, usize> =
        std::collections::HashMap::with_capacity(n_mass);
    for (row, &k) in rows.iter().enumerate() {
        row_by_k.insert(k, row);
    }

    let mut mass_axis = vec![f64::NAN; n_mass];
    for (row, &k) in rows.iter().enumerate() {
        mass_axis[row] = mass_of(k as f64);
    }
    let mut time_axis = vec![0.0f64; n_time];
    for scan in 0..n_time {
        let a = axis.get(scan).copied().unwrap_or(f64::NAN);
        time_axis[scan] = if a.is_finite() { a } else { scan as f64 };
    }

    let mut map = vec![0.0f64; n_mass * n_time];
    for (scan, &(start, end)) in scans.iter().enumerate() {
        for i in start..end {
            if !keep(intensity[i], mz[i]) {
                continue;
            }
            let raw = index_of(mz[i]);
            if !raw.is_finite() || raw < 0.0 {
                continue;
            }
            let k = (raw + 0.5).floor() as i64;
            if let Some(&row) = row_by_k.get(&k) {
                map[row * n_time + scan] += intensity[i];
            }
        }
    }
    // comble: a single empty cell between two non-empty m/z neighbours gets
    // the larger of them (computed from the unfilled map, never cascading).
    let source = map.clone();
    for row in 1..n_mass.saturating_sub(1) {
        if rows[row + 1] - rows[row] != 1 {
            continue;
        }
        for t in 0..n_time {
            let here = source[row * n_time + t];
            if here != 0.0 {
                continue;
            }
            let before = source[(row - 1) * n_time + t];
            let after = source[(row + 1) * n_time + t];
            if before != 0.0 && after != 0.0 {
                map[row * n_time + t] = if before > after { before } else { after };
            }
        }
    }

    out[0] = n_mass as f64;
    out[1] = n_time as f64;
    out[5] = STATUS_OK;
    let mut flat = out;
    flat.extend_from_slice(&mass_axis);
    flat.extend_from_slice(&time_axis);
    flat.extend_from_slice(&map);
    flat
}

fn median_diff(pairs: &[(f64, f64)]) -> f64 {
    if pairs.is_empty() {
        return f64::NAN;
    }
    let mut diffs: Vec<f64> = pairs.iter().map(|p| p.1).filter(|d| d.is_finite() && *d > 0.0).collect();
    if diffs.is_empty() {
        return f64::NAN;
    }
    diffs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = diffs.len();
    if n % 2 == 1 {
        diffs[n / 2]
    } else {
        0.5 * (diffs[n / 2 - 1] + diffs[n / 2])
    }
}

fn find_parent(parent: &mut [u32], mut k: u32) -> u32 {
    let mut root = k;
    while parent[root as usize] != root {
        root = parent[root as usize];
    }
    while parent[k as usize] != root {
        let next = parent[k as usize];
        parent[k as usize] = root;
        k = next;
    }
    root
}

struct Island {
    pixels: f64,
    intensity: f64,
    sum_i_m: f64,
    sum_i_t: f64,
    sum_i_m2: f64,
    sum_i_t2: f64,
    min_row: usize,
    max_row: usize,
    min_col: usize,
    max_col: usize,
    max_intensity: f64,
    at_max_col: usize,
}

/// Hoshen–Kopelman islands on a map, 4-connected, with the legacy filters:
/// minimum pixel count, minimum time span in points, and optionally dropping
/// single-row (Δm = 0) islands.
///
/// Output layout:
/// header [nIslands, nTotal, nMass, nTime, minPixels, minTimePoints, dropSingleMass, 0]
/// then 11 columns of length nIslands:
///   pixels, intensity, massMin, massMax, massCentroid, sigmaMass,
///   timeMin, timeMax, timeCentroid, sigmaTime, timeAtMax
/// then labels[nMass*nTime]: kept island index + 1, 0 for removed/background.
#[wasm_bindgen]
pub fn chromato_islands(
    map: &[f64],
    n_mass: usize,
    n_time: usize,
    mass_axis: &[f64],
    time_axis: &[f64],
    min_pixels: f64,
    min_time_points: f64,
    drop_single_mass: f64,
) -> Vec<f64> {
    let cells = n_mass.saturating_mul(n_time);
    let mut out = vec![0.0f64; CHROMATO_HEADER];
    out[2] = n_mass as f64;
    out[3] = n_time as f64;
    out[4] = min_pixels;
    out[5] = min_time_points;
    out[6] = if drop_single_mass > 0.0 { 1.0 } else { 0.0 };
    if cells == 0 || map.len() < cells || mass_axis.len() < n_mass || time_axis.len() < n_time {
        return out;
    }

    let mut labels: Vec<u32> = vec![u32::MAX; cells];
    let mut parent: Vec<u32> = Vec::new();
    let mut next_label: u32 = 0;
    for row in 0..n_mass {
        for col in 0..n_time {
            let value = map[row * n_time + col];
            if !(value != 0.0) {
                continue;
            }
            let left = if col > 0 {
                let l = labels[row * n_time + col - 1];
                if l == u32::MAX { None } else { Some(l) }
            } else {
                None
            };
            let above = if row > 0 {
                let a = labels[(row - 1) * n_time + col];
                if a == u32::MAX { None } else { Some(a) }
            } else {
                None
            };
            let label = match (left, above) {
                (None, None) => {
                    let id = next_label;
                    parent.push(id);
                    next_label += 1;
                    id
                }
                (Some(l), None) => find_parent(&mut parent, l),
                (None, Some(a)) => find_parent(&mut parent, a),
                (Some(l), Some(a)) => {
                    let rl = find_parent(&mut parent, l);
                    let ra = find_parent(&mut parent, a);
                    if rl != ra {
                        parent[rl as usize] = ra;
                    }
                    find_parent(&mut parent, ra)
                }
            };
            labels[row * n_time + col] = label;
        }
    }

    // Remap roots to contiguous ids in first-appearance order (mass-major).
    let mut root_to_id: std::collections::HashMap<u32, u32> = std::collections::HashMap::new();
    let mut islands: Vec<Island> = Vec::new();
    let mut per_cell: Vec<u32> = vec![u32::MAX; cells];
    for row in 0..n_mass {
        let mass = mass_axis[row];
        for col in 0..n_time {
            let l = labels[row * n_time + col];
            if l == u32::MAX {
                continue;
            }
            let root = find_parent(&mut parent, l);
            let id = match root_to_id.get(&root) {
                Some(&id) => id,
                None => {
                    let id = islands.len() as u32;
                    root_to_id.insert(root, id);
                    islands.push(Island {
                        pixels: 0.0,
                        intensity: 0.0,
                        sum_i_m: 0.0,
                        sum_i_t: 0.0,
                        sum_i_m2: 0.0,
                        sum_i_t2: 0.0,
                        min_row: row,
                        max_row: row,
                        min_col: col,
                        max_col: col,
                        max_intensity: f64::NEG_INFINITY,
                        at_max_col: col,
                    });
                    id
                }
            };
            per_cell[row * n_time + col] = id;
            let value = map[row * n_time + col];
            let time = time_axis[col];
            let island = &mut islands[id as usize];
            island.pixels += 1.0;
            island.intensity += value;
            island.sum_i_m += value * mass;
            island.sum_i_t += value * time;
            island.sum_i_m2 += value * mass * mass;
            island.sum_i_t2 += value * time * time;
            if row < island.min_row { island.min_row = row; }
            if row > island.max_row { island.max_row = row; }
            if col < island.min_col { island.min_col = col; }
            if col > island.max_col { island.max_col = col; }
            if value > island.max_intensity {
                island.max_intensity = value;
                island.at_max_col = col;
            }
        }
    }

    let n_total = islands.len();
    let mut kept: Vec<usize> = Vec::new();
    for (index, island) in islands.iter().enumerate() {
        if island.pixels < min_pixels {
            continue;
        }
        if drop_single_mass > 0.0 && island.max_row == island.min_row {
            continue;
        }
        if ((island.max_col - island.min_col) as f64) < min_time_points {
            continue;
        }
        kept.push(index);
    }
    let n_kept = kept.len();
    out[0] = n_kept as f64;
    out[1] = n_total as f64;

    const COLUMNS: usize = 11;
    let mut columns: Vec<Vec<f64>> = vec![Vec::with_capacity(n_kept); COLUMNS];
    let mut id_remap: Vec<u32> = vec![0; n_total];
    for (slot, &index) in kept.iter().enumerate() {
        id_remap[index] = slot as u32 + 1;
        let island = &islands[index];
        let weight = if island.intensity != 0.0 { island.intensity } else { 1.0 };
        let mass_centroid = island.sum_i_m / weight;
        let time_centroid = island.sum_i_t / weight;
        let var_mass = (island.sum_i_m2 / weight - mass_centroid * mass_centroid).max(0.0);
        let var_time = (island.sum_i_t2 / weight - time_centroid * time_centroid).max(0.0);
        columns[0].push(island.pixels);
        columns[1].push(island.intensity);
        columns[2].push(mass_axis[island.min_row]);
        columns[3].push(mass_axis[island.max_row]);
        columns[4].push(mass_centroid);
        columns[5].push(var_mass.sqrt());
        columns[6].push(time_axis[island.min_col]);
        columns[7].push(time_axis[island.max_col]);
        columns[8].push(time_centroid);
        columns[9].push(var_time.sqrt());
        columns[10].push(time_axis[island.at_max_col]);
    }

    let mut flat = out;
    for column in columns {
        flat.extend_from_slice(&column);
    }
    let mut kept_labels = vec![0.0f64; cells];
    for cell in 0..cells {
        let id = per_cell[cell];
        if id != u32::MAX {
            let remapped = id_remap[id as usize];
            if remapped > 0 {
                kept_labels[cell] = remapped as f64;
            }
        }
    }
    flat.extend_from_slice(&kept_labels);
    flat
}
