/* @ts-self-types="./attribrustor.d.ts" */

export class CalibrationFitResult {
    static __wrap(ptr) {
        const obj = Object.create(CalibrationFitResult.prototype);
        obj.__wbg_ptr = ptr;
        CalibrationFitResultFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CalibrationFitResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_calibrationfitresult_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get coeffs() {
        const ret = wasm.calibrationfitresult_coeffs(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get rmse() {
        const ret = wasm.calibrationfitresult_rmse(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) CalibrationFitResult.prototype[Symbol.dispose] = CalibrationFitResult.prototype.free;

export class DistributionFit2DResult {
    static __wrap(ptr) {
        const obj = Object.create(DistributionFit2DResult.prototype);
        obj.__wbg_ptr = ptr;
        DistributionFit2DResultFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DistributionFit2DResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_distributionfit2dresult_free(ptr, 0);
    }
    /**
     * @returns {boolean}
     */
    get converged() {
        const ret = wasm.distributionfit2dresult_converged(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get iterations() {
        const ret = wasm.distributionfit2dresult_iterations(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get parameters() {
        const ret = wasm.distributionfit2dresult_parameters(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get sse() {
        const ret = wasm.distributionfit2dresult_sse(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Float64Array}
     */
    get y_pred() {
        const ret = wasm.distributionfit2dresult_y_pred(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) DistributionFit2DResult.prototype[Symbol.dispose] = DistributionFit2DResult.prototype.free;

export class DistributionFitResult {
    static __wrap(ptr) {
        const obj = Object.create(DistributionFitResult.prototype);
        obj.__wbg_ptr = ptr;
        DistributionFitResultFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DistributionFitResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_distributionfitresult_free(ptr, 0);
    }
    /**
     * @returns {boolean}
     */
    get converged() {
        const ret = wasm.distributionfitresult_converged(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get iterations() {
        const ret = wasm.distributionfitresult_iterations(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get parameters() {
        const ret = wasm.distributionfitresult_parameters(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get sse() {
        const ret = wasm.distributionfitresult_sse(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Float64Array}
     */
    get y_pred() {
        const ret = wasm.distributionfitresult_y_pred(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) DistributionFitResult.prototype[Symbol.dispose] = DistributionFitResult.prototype.free;

/**
 * Ce que rend `forest_grow`.
 *
 * Les tableaux sont PLATS et non entrelacés: c'est la forme que le worker
 * transporte et que `toFloat64` rend directement. Les composants sont ORDONNÉS
 * par taille décroissante puis par indice de sommet croissant — le même tri que
 * le `Sort2D(...,1,1,-1)` d'Igor, rendu déterministe.
 */
export class Forest {
    static __wrap(ptr) {
        const obj = Object.create(Forest.prototype);
        obj.__wbg_ptr = ptr;
        ForestFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ForestFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_forest_free(ptr, 0);
    }
    /**
     * Combien de paires ont trouvé une référence. C'est le DIAGNOSTIC qui
     * compte: le nombre d'arêtes possibles avant le tri et le plafond de degré,
     * donc il dit si un composant est pauvre par absence de liens ou par abandon.
     * @returns {number}
     */
    get candidates() {
        const ret = wasm.forest_candidates(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get component_count() {
        const ret = wasm.forest_component_count(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Float64Array}
     */
    get component_max_intensity() {
        const ret = wasm.forest_component_max_intensity(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * Le rang du composant de chaque point, dans les tableaux de composants.
     * @returns {Float64Array}
     */
    get component_of() {
        const ret = wasm.forest_component_of(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get component_peak_mass() {
        const ret = wasm.forest_component_peak_mass(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get component_root() {
        const ret = wasm.forest_component_root(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * La masse du sommet le plus LÉGER du composant — l'ancêtre qu'Igor
     * prenait dans `roipnts[0]`, et donc celui qu'il attribuait.
     * @returns {Float64Array}
     */
    get component_root_mass() {
        const ret = wasm.forest_component_root_mass(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get component_size() {
        const ret = wasm.forest_component_size(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * Le poids TOTAL de l'arbre du composant: la somme des erreurs de ses
     * arêtes. C'est la grandeur que l'on compare entre deux lectures du même
     * spectre, et ce n'est PAS la somme des poids de toutes les arêtes
     * candidates — seulement de celles que Kruskal a gardées.
     * @returns {Float64Array}
     */
    get component_weight() {
        const ret = wasm.forest_component_weight(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * Où s'arrête l'arbre: combien de candidats Kruskal a consommés. Inférieur
     * à `candidates` quand la coupure a mordu, égal sinon.
     * @returns {number}
     */
    get cut_used() {
        const ret = wasm.forest_cut_used(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Float64Array}
     */
    get degree() {
        const ret = wasm.forest_degree(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get edge_count() {
        const ret = wasm.forest_edge_count(this.__wbg_ptr);
        return ret;
    }
    /**
     * L'indice, dans la liste des RÉFÉRENCES, de celle qui a matché l'arête.
     * C'est ce qui permet à l'écran d'écrire « CH2 » sur un lien sans que le
     * noyau ait jamais su ce qu'est une formule.
     * @returns {Float64Array}
     */
    get edge_standard() {
        const ret = wasm.forest_edge_standard(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get edge_u() {
        const ret = wasm.forest_edge_u(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get edge_v() {
        const ret = wasm.forest_edge_v(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get edge_weight() {
        const ret = wasm.forest_edge_weight(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get isolated() {
        const ret = wasm.forest_isolated(this.__wbg_ptr);
        return ret;
    }
    /**
     * LA COURBE: tous les poids, triés. C'est ce que le panneau trace, et ce
     * sur quoi se règle la coupure.
     * @returns {Float64Array}
     */
    get weights() {
        const ret = wasm.forest_weights(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) Forest.prototype[Symbol.dispose] = Forest.prototype.free;

export class PersistenceAnalysis {
    static __wrap(ptr) {
        const obj = Object.create(PersistenceAnalysis.prototype);
        obj.__wbg_ptr = ptr;
        PersistenceAnalysisFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PersistenceAnalysisFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_persistenceanalysis_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get birth_indices() {
        const ret = wasm.persistenceanalysis_birth_indices(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get births() {
        const ret = wasm.persistenceanalysis_births(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get centroid_x() {
        const ret = wasm.persistenceanalysis_centroid_x(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get deaths() {
        const ret = wasm.persistenceanalysis_deaths(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get integrated_mass() {
        const ret = wasm.persistenceanalysis_integrated_mass(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get points_x() {
        const ret = wasm.persistenceanalysis_points_x(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get points_y() {
        const ret = wasm.persistenceanalysis_points_y(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get slope() {
        const ret = wasm.persistenceanalysis_slope(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) PersistenceAnalysis.prototype[Symbol.dispose] = PersistenceAnalysis.prototype.free;

export class PersistenceClassification {
    static __wrap(ptr) {
        const obj = Object.create(PersistenceClassification.prototype);
        obj.__wbg_ptr = ptr;
        PersistenceClassificationFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PersistenceClassificationFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_persistenceclassification_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get discarded_births() {
        const ret = wasm.persistenceclassification_discarded_births(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get discarded_deaths() {
        const ret = wasm.persistenceclassification_discarded_deaths(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get kept_births() {
        const ret = wasm.persistenceclassification_kept_births(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get kept_centroid_x() {
        const ret = wasm.persistenceclassification_kept_centroid_x(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get kept_count() {
        const ret = wasm.persistenceclassification_kept_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get kept_deaths() {
        const ret = wasm.persistenceclassification_kept_deaths(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get kept_indices() {
        const ret = wasm.persistenceclassification_kept_indices(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get kept_integrated_mass() {
        const ret = wasm.persistenceclassification_kept_integrated_mass(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get kept_points_x() {
        const ret = wasm.persistenceclassification_kept_points_x(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get kept_points_y() {
        const ret = wasm.persistenceclassification_kept_points_y(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) PersistenceClassification.prototype[Symbol.dispose] = PersistenceClassification.prototype.free;

/**
 * A candidate peak reduced to what the filter decides on.
 */
export class RadioDecision {
    static __wrap(ptr) {
        const obj = Object.create(RadioDecision.prototype);
        obj.__wbg_ptr = ptr;
        RadioDecisionFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RadioDecisionFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_radiodecision_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get indices() {
        const ret = wasm.radiodecision_indices(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    get is_radio() {
        const ret = wasm.radiodecision_is_radio(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get kept_count() {
        const ret = wasm.radiodecision_kept_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get points_x() {
        const ret = wasm.radiodecision_points_x(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get points_y() {
        const ret = wasm.radiodecision_points_y(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get reference_ppm() {
        const ret = wasm.radiodecision_reference_ppm(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get threshold_ppm() {
        const ret = wasm.radiodecision_threshold_ppm(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Float64Array}
     */
    get widths_ppm() {
        const ret = wasm.radiodecision_widths_ppm(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) RadioDecision.prototype[Symbol.dispose] = RadioDecision.prototype.free;

/**
 * Ce que le kernel rend, par lecture gardée.
 *
 * `peak` est l'INDICE du point le plus proche dans le tableau de masses,
 * `error_ppm` l'écart signé, et `counts` les multiplicités — les « coefficients
 * du radix », qui suffisent à JS pour reconstruire la formule sans refaire le
 * crible.
 */
export class Reading {
    static __wrap(ptr) {
        const obj = Object.create(Reading.prototype);
        obj.__wbg_ptr = ptr;
        ReadingFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ReadingFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_reading_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get charge() {
        const ret = wasm.reading_charge(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Uint32Array}
     */
    get counts() {
        const ret = wasm.reading_counts(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get error_ppm() {
        const ret = wasm.reading_error_ppm(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get log_probability() {
        const ret = wasm.reading_log_probability(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get mass() {
        const ret = wasm.reading_mass(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get peak() {
        const ret = wasm.reading_peak(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) Reading.prototype[Symbol.dispose] = Reading.prototype.free;

/**
 * One histogram bar: the graph needs centres and counts, nothing else.
 */
export class TrimHistogram {
    static __wrap(ptr) {
        const obj = Object.create(TrimHistogram.prototype);
        obj.__wbg_ptr = ptr;
        TrimHistogramFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TrimHistogramFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_trimhistogram_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get centres() {
        const ret = wasm.trimhistogram_centres(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get counts() {
        const ret = wasm.trimhistogram_counts(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get dropped() {
        const ret = wasm.trimhistogram_dropped(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get max() {
        const ret = wasm.trimhistogram_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
        const ret = wasm.trimhistogram_min(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) TrimHistogram.prototype[Symbol.dispose] = TrimHistogram.prototype.free;

/**
 * A trimmed wave. Deliberately minimal: the bounds are echoed for the shell,
 * but nothing method-related lives here, because trim_apply is a pure
 * two-bounds primitive.
 */
export class TrimResult {
    static __wrap(ptr) {
        const obj = Object.create(TrimResult.prototype);
        obj.__wbg_ptr = ptr;
        TrimResultFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TrimResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_trimresult_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get high_bound() {
        const ret = wasm.trimresult_high_bound(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get kept_count() {
        const ret = wasm.trimresult_kept_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get kept_indices() {
        const ret = wasm.trimresult_kept_indices(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get low_bound() {
        const ret = wasm.trimresult_low_bound(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Float64Array}
     */
    get points_x() {
        const ret = wasm.trimresult_points_x(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    get points_y() {
        const ret = wasm.trimresult_points_y(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get total_count() {
        const ret = wasm.trimresult_total_count(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) TrimResult.prototype[Symbol.dispose] = TrimResult.prototype.free;

/**
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
export function add(a, b) {
    const ret = wasm.add(a, b);
    return ret;
}

/**
 * @param {Float64Array} data
 * @param {number} scalar
 */
export function add_scalar(data, scalar) {
    var ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    var len0 = WASM_VECTOR_LEN;
    wasm.add_scalar(ptr0, len0, data, scalar);
}

/**
 *
 * `z` is the ONE knob, and it is a statistical convention rather than a fitted
 * setting: a peak is "radio" when its width sits z robust sigma above the
 * median width of the spectrum. Since the reference is measured on the data in
 * hand, the filter follows the instrument's actual resolution instead of a
 * hard-coded one, and the false-positive rate stays a property of the spread
 * rather than of how many peaks the spectrum happens to contain.
 * @param {Float64Array} core
 * @param {number} stride
 * @param {Float64Array} points_x
 * @param {Float64Array} points_y
 * @param {Float64Array} points_index
 * @param {number} z
 * @returns {RadioDecision}
 */
export function anti_radio_filter(core, stride, points_x, points_y, points_index, z) {
    const ptr0 = passArrayF64ToWasm0(core, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(points_x, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(points_y, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(points_index, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.anti_radio_filter(ptr0, len0, stride, ptr1, len1, ptr2, len2, ptr3, len3, z);
    return RadioDecision.__wrap(ret);
}

/**
 * A z READ FROM THE DATA, which is a different thing from the 3σ convention.
 *
 * The MAD is a spread; the cut has to be somewhere. When the widths form one
 * population the two agree, but when a spectrum is MOSTLY radio - a dirty
 * sample, a failed acquisition - the MAD is inflated by the very peaks the
 * filter should catch, and 3σ then rejects nothing. A gap does not have that
 * failure mode: it measures where the bulk ends whatever lies beyond.
 *
 * The cut is read as the largest gap between consecutive sorted widths, in
 * robust sigma, and only when that gap is far larger than the typical spacing
 * between neighbours. Two earlier attempts are worth recording, because both
 * are plausible and both are wrong:
 *   - a fixed quantile (90th) lands INSIDE the tight cluster when there is one
 *     wide peak in eight, and reports a z of about 1, which would reject the
 *     whole cluster;
 *   - a ratio to the median width is not scale-free - a comb of near-identical
 *     peaks has a vanishing MAD, and the ratio to the outlier explodes.
 * @param {Float64Array} core
 * @param {number} stride
 * @param {Float64Array} points_index
 * @returns {number}
 */
export function anti_radio_guess_z(core, stride, points_index) {
    const ptr0 = passArrayF64ToWasm0(core, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(points_index, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.anti_radio_guess_z(ptr0, len0, stride, ptr1, len1);
    return ret;
}

/**
 * @param {Float64Array} data
 */
export function arrust(data) {
    var ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    var len0 = WASM_VECTOR_LEN;
    wasm.arrust(ptr0, len0, data);
}

/**
 * @param {Uint32Array} compositions
 * @param {number} n_compositions
 * @param {number} k
 * @returns {Float64Array}
 */
export function barycentric_project(compositions, n_compositions, k) {
    const ptr0 = passArray32ToWasm0(compositions, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.barycentric_project(ptr0, len0, n_compositions, k);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} compositions
 * @param {number} n_compositions
 * @param {number} k
 * @returns {Float64Array}
 */
export function barycentric_project_f64(compositions, n_compositions, k) {
    const ptr0 = passArrayF64ToWasm0(compositions, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.barycentric_project_f64(ptr0, len0, n_compositions, k);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {bigint} n
 * @returns {bigint}
 */
export function bench(n) {
    const ret = wasm.bench(n);
    return BigInt.asUintN(64, ret);
}

/**
 * Applies calibration coefficients to an array of x values.
 *
 * `x` is the input array of measured m/z values.
 * `coeffs` are the calibration coefficients from `calibration_fit`.
 * `mode` must match the mode used for fitting.
 * @param {Float64Array} x
 * @param {Float64Array} coeffs
 * @param {string} mode
 * @returns {Float64Array}
 */
export function calibration_apply(x, coeffs, mode) {
    const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(coeffs, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passStringToWasm0(mode, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.calibration_apply(ptr0, len0, ptr1, len1, ptr2, len2);
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * Applies 2D calibration: corrected_mz = measured_mz / (1 + error_ppm/1e6)
 *
 * `x` - measured m/z array
 * `y` - intensity array (same length as x)
 * `coeffs` - coefficients from calibration_fit_2d
 * `mode` - must match mode used for fitting
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {Float64Array} coeffs
 * @param {string} mode
 * @returns {Float64Array}
 */
export function calibration_apply_2d(x, y, coeffs, mode) {
    const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(coeffs, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passStringToWasm0(mode, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.calibration_apply_2d(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
    var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v5;
}

/**
 * Fits a polynomial calibration from reference points.
 *
 * `ref_x` are the measured m/z values (from the spectrum).
 * `ref_y` are the true m/z values (from the formula collection).
 * `mode` selects the polynomial degree: "linear" (a*x+b), "quadratic" (a*x^2+b*x+c), "cubic" (a*x^3+b*x^2+c*x+d).
 *
 * Returns coefficients in descending order for quadratic/cubic:
 * - linear: [a, b]           → y = a*x + b
 * - quadratic: [a, b, c]     → y = a*x^2 + b*x + c
 * - cubic: [a, b, c, d]      → y = a*x^3 + b*x^2 + c*x + d
 * @param {Float64Array} ref_x
 * @param {Float64Array} ref_y
 * @param {string} mode
 * @returns {CalibrationFitResult}
 */
export function calibration_fit(ref_x, ref_y, mode) {
    const ptr0 = passArrayF64ToWasm0(ref_x, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(ref_y, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passStringToWasm0(mode, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.calibration_fit(ptr0, len0, ptr1, len1, ptr2, len2);
    return CalibrationFitResult.__wrap(ret);
}

/**
 * 2D calibration: fits error_ppm = f(measured_mz, intensity)
 *
 * `measured_mz` - measured m/z values from spectrum
 * `intensity` - intensity values at those m/z
 * `error_ppm` - error in ppm (measured - true) / true * 1e6
 * `mode` - "linear2d", "quadratic2d", "cubic2d"
 *
 * Returns coefficients for error_ppm surface:
 * - linear2d: [a, b, c]           → error = a*mz + b*intensity + c
 * - quadratic2d: [a, b, c, d, e, f] → error = a*mz² + b*int² + c*mz*int + d*mz + e*int + f
 * - cubic2d: 10 coeffs (full 3rd order)
 * @param {Float64Array} measured_mz
 * @param {Float64Array} intensity
 * @param {Float64Array} error_ppm
 * @param {string} mode
 * @returns {CalibrationFitResult}
 */
export function calibration_fit_2d(measured_mz, intensity, error_ppm, mode) {
    const ptr0 = passArrayF64ToWasm0(measured_mz, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(intensity, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(error_ppm, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passStringToWasm0(mode, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.calibration_fit_2d(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
    return CalibrationFitResult.__wrap(ret);
}

/**
 * Hoshen–Kopelman islands on a map, 4-connected, with the legacy filters:
 * minimum pixel count, minimum time span in points, and optionally dropping
 * single-row (Δm = 0) islands.
 *
 * Output layout:
 * header [nIslands, nTotal, nMass, nTime, minPixels, minTimePoints, dropSingleMass, 0]
 * then 11 columns of length nIslands:
 *   pixels, intensity, massMin, massMax, massCentroid, sigmaMass,
 *   timeMin, timeMax, timeCentroid, sigmaTime, timeAtMax
 * then labels[nMass*nTime]: kept island index + 1, 0 for removed/background.
 * @param {Float64Array} map
 * @param {number} n_mass
 * @param {number} n_time
 * @param {Float64Array} mass_axis
 * @param {Float64Array} time_axis
 * @param {number} min_pixels
 * @param {number} min_time_points
 * @param {number} drop_single_mass
 * @returns {Float64Array}
 */
export function chromato_islands(map, n_mass, n_time, mass_axis, time_axis, min_pixels, min_time_points, drop_single_mass) {
    const ptr0 = passArrayF64ToWasm0(map, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(mass_axis, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(time_axis, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.chromato_islands(ptr0, len0, n_mass, n_time, ptr1, len1, ptr2, len2, min_pixels, min_time_points, drop_single_mass);
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * Map construction. Output layout:
 * header [nMass, nTime, noiseCut, gridParam, minMass, status, gridMode, nSelected]
 * then massAxis[nMass], timeAxis[nTime], map[nMass*nTime] (row-major, mass-major).
 * gridMode 0 = quadratic (gridParam = C), 1 = linear (gridParam = step).
 * @param {Float64Array} mz
 * @param {Float64Array} intensity
 * @param {Float64Array} offsets
 * @param {Float64Array} axis
 * @param {number} noise
 * @param {number} noise_sigma
 * @param {number} min_mass
 * @param {number} max_mass
 * @returns {Float64Array}
 */
export function chromato_map(mz, intensity, offsets, axis, noise, noise_sigma, min_mass, max_mass) {
    const ptr0 = passArrayF64ToWasm0(mz, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(intensity, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.chromato_map(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, noise, noise_sigma, min_mass, max_mass);
    var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v5;
}

/**
 * `points_index` is the position of each point in the INPUT wave (the
 * birth_indices of persistent_homology_0d_waves, already sorted and aligned
 * with the points). It is carried through the classifier untouched: the slope
 * decides WHICH points survive, never where they came from.
 * @param {Float64Array} births
 * @param {Float64Array} deaths
 * @param {Float64Array} points_x
 * @param {Float64Array} points_y
 * @param {Float64Array} points_index
 * @param {number} slope
 * @param {Float64Array} integrated_mass
 * @param {Float64Array} centroid_x
 * @returns {PersistenceClassification}
 */
export function classify_persistence_0d(births, deaths, points_x, points_y, points_index, slope, integrated_mass, centroid_x) {
    const ptr0 = passArrayF64ToWasm0(births, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(deaths, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(points_x, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(points_y, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(points_index, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(integrated_mass, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ptr6 = passArrayF64ToWasm0(centroid_x, wasm.__wbindgen_malloc);
    const len6 = WASM_VECTOR_LEN;
    const ret = wasm.classify_persistence_0d(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, slope, ptr5, len5, ptr6, len6);
    return PersistenceClassification.__wrap(ret);
}

/**
 * @param {Float64Array} distances
 * @param {number} n
 * @param {number} linkage
 * @returns {Float64Array}
 */
export function comparison_agglomerative(distances, n, linkage) {
    const ptr0 = passArrayF64ToWasm0(distances, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.comparison_agglomerative(ptr0, len0, n, linkage);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} rows
 * @param {number} n_rows
 * @param {number} n_cols
 * @returns {Float64Array}
 */
export function comparison_barycentric(rows, n_rows, n_cols) {
    const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.comparison_barycentric(ptr0, len0, n_rows, n_cols);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} rows
 * @param {number} n_rows
 * @param {number} n_cols
 * @param {number} metric
 * @returns {Float64Array}
 */
export function comparison_pairwise(rows, n_rows, n_cols, metric) {
    const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.comparison_pairwise(ptr0, len0, n_rows, n_cols, metric);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} data
 * @param {number} n_samples
 * @param {number} n_features
 * @param {number} n_components
 * @param {boolean} standardize
 * @returns {Float64Array}
 */
export function comparison_pca(data, n_samples, n_features, n_components, standardize) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.comparison_pca(ptr0, len0, n_samples, n_features, n_components, standardize);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} xs
 * @param {Float64Array} ys
 * @param {Uint32Array} offsets
 * @param {number} requested_width
 * @param {number} requested_min_x
 * @param {number} requested_max_x
 * @returns {Float64Array}
 */
export function comparison_rebin(xs, ys, offsets, requested_width, requested_min_x, requested_max_x) {
    const ptr0 = passArrayF64ToWasm0(xs, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(ys, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArray32ToWasm0(offsets, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.comparison_rebin(ptr0, len0, ptr1, len1, ptr2, len2, requested_width, requested_min_x, requested_max_x);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
export function compute(a, b) {
    const ret = wasm.compute(a, b);
    return ret;
}

/**
 * Les bornes de multiplicité ne sont PAS calculées ici.
 *
 * Elles viennent de `AttributionPlan.capsFor`, en JS, et c'est la seule façon
 * d'avoir raison: la borne d'un ADDUCT dépend de la FENÊTRE D'IONISATION, que
 * seul le plan connaît. Une brique est bornée par `maxMass // mass`; un adduit
 * est borné par la charge maximale autorisée, parce qu'un [2+] en fenêtre ±10
 * donnerait sinon un volume absurde.
 *
 * Le calcul ici serait un second endroit où décider, donc un second endroit où
 * se tromper — et l'erreur serait invisible: le crible rendrait des
 * combinaisons, dans le mauvais ordre peut-être, sans qu'aucun test le voie.
 *
 * `caps_for` a longtemps existé ici et faisait ce calcul. Elle a été retirée
 * après qu'un test eut Tourné en boucle indéfiniment: un adduit SANS ATOME a
 * une masse négative, donc `maxMass / mass` est négatif, donc `max(0)` donne
 * 0… et un `[2+]` en fenêtre ±3 rendait zéro combinaison, alors qu'il est
 * l'adduit le plus utile d'un plan. La borne par la charge ne se devine pas
 * depuis les masses, et c'est exactement pour ça qu'elle vit dans le plan.
 * Le crible exhaustif, par tas.
 *
 * * `item_masses` la masse de chaque brique: somme des atomes pour une brique
 *   de masse, masse de l'ION pour un adduit
 * * `item_charges` la charge de chaque brique; 0 pour une brique de masse
 * * `caps` la multiplicité maximale de chaque brique, calculée par le plan
 * * `max_mass` le plafond de masse totale
 * * `limit` le nombre maximal d'états rendus
 *
 * La sortie est un `Vec<f64>` PLAT de `STRIDE` valeurs par état, dans l'ordre
 * du tas — donc par masse croissante. Un seul `Vec` et non un struct à getters:
 * c'est le format que le projet utilise partout (`fkmd`,
 * `persistent_homology_0d`), il n'alloue rien côté JS, et il évite le `Copy`
 * que `#[wasm_bindgen(getter)]` exige sur un champ `Vec` dans la version de
 * wasm-bindgen d'ici.
 *
 * La charge totale d'un état est la SOMME des charges des briques employées, et
 * c'est elle que la fenêtre d'ionisation filtrera côté JS. Le kernel ne connaît
 * pas la fenêtre: il rend ce qui existe, et le shell décide ce qui compte — la
 * même séparation que partout ailleurs dans le projet.
 *
 * Le plafond borne à la fois le nombre de COPIES d'une brique et la somme. La
 * masse ne peut qu'augmenter en ajoutant une brique, donc un état trop lourd ne
 * peut jamais s'alléger en remontant, et l'élagage est sûr.
 * @param {Float64Array} item_masses
 * @param {Float64Array} item_charges
 * @param {Uint32Array} caps
 * @param {number} max_mass
 * @param {number} limit
 * @returns {Float64Array}
 */
export function crible_heap(item_masses, item_charges, caps, max_mass, limit) {
    const ptr0 = passArrayF64ToWasm0(item_masses, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(item_charges, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArray32ToWasm0(caps, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.crible_heap(ptr0, len0, ptr1, len1, ptr2, len2, max_mass, limit);
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * LE KERNEL: le crible mixte du nœud, avec la sélection par pic à l'intérieur.
 *
 * Les tableaux viennent du plan et sont déjà triés; le kernel ne les retrie pas.
 * Il rend un `Vec<Reading>` de TAILLE FIXE — au plus `masses.len() * best_matches`
 * — quel que soit l'espace exploré. C'est le point: le JS rendait TOUS les
 * états, et c'est ce tableau-là qui épuisait la mémoire du navigateur.
 * @param {Float64Array} item_masses
 * @param {Float64Array} item_charges
 * @param {Float64Array} log_probs
 * @param {Uint32Array} caps
 * @param {Float64Array} masses
 * @param {number} max_mass
 * @param {number} min_mass
 * @param {number} ppm
 * @param {number} best_matches
 * @param {any} plan
 * @returns {Reading[]}
 */
export function crible_mixed_radix(item_masses, item_charges, log_probs, caps, masses, max_mass, min_mass, ppm, best_matches, plan) {
    const ptr0 = passArrayF64ToWasm0(item_masses, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(item_charges, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(log_probs, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArray32ToWasm0(caps, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(masses, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ret = wasm.crible_mixed_radix(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, max_mass, min_mass, ppm, best_matches, plan);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v6 = getArrayJsValueFromWasm0(ret[0], ret[1]);
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v6;
}

/**
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {string} model_name
 * @param {Float64Array} initial
 * @param {Float64Array} lower
 * @param {Float64Array} upper
 * @param {number} m0
 * @param {number} mass_unit
 * @param {boolean} x_is_index
 * @param {boolean} poisson_limit
 * @param {number} trials
 * @param {boolean} mass_weighted
 * @param {string} variance_mode
 * @param {number} max_iterations
 * @returns {DistributionFitResult}
 */
export function distribution_fit(x, y, model_name, initial, lower, upper, m0, mass_unit, x_is_index, poisson_limit, trials, mass_weighted, variance_mode, max_iterations) {
    const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passStringToWasm0(model_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(initial, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(lower, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(upper, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ptr6 = passStringToWasm0(variance_mode, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len6 = WASM_VECTOR_LEN;
    const ret = wasm.distribution_fit(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, m0, mass_unit, x_is_index, poisson_limit, trials, mass_weighted, ptr6, len6, max_iterations);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DistributionFitResult.__wrap(ret[0]);
}

/**
 * @param {Float64Array} xi
 * @param {Float64Array} xj
 * @param {Float64Array} y
 * @param {string} model_name
 * @param {Float64Array} initial
 * @param {Float64Array} lower
 * @param {Float64Array} upper
 * @param {boolean} mass_weighted
 * @param {string} variance_mode
 * @param {number} max_iterations
 * @returns {DistributionFit2DResult}
 */
export function distribution_fit_2d(xi, xj, y, model_name, initial, lower, upper, mass_weighted, variance_mode, max_iterations) {
    const ptr0 = passArrayF64ToWasm0(xi, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(xj, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passStringToWasm0(model_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(initial, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(lower, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ptr6 = passArrayF64ToWasm0(upper, wasm.__wbindgen_malloc);
    const len6 = WASM_VECTOR_LEN;
    const ptr7 = passStringToWasm0(variance_mode, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len7 = WASM_VECTOR_LEN;
    const ret = wasm.distribution_fit_2d(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, mass_weighted, ptr7, len7, max_iterations);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DistributionFit2DResult.__wrap(ret[0]);
}

/**
 * Applies the F-KMD transform to a canonical core.
 *
 * Returns a FLAT, non-interleaved `[x'0..x'N, y'0..y'N]` — the same layout the
 * input came in, so the shell can hand it straight to `Wave.fromCoordinates`
 * without a second reshape.
 *
 * The output y is the DEFECT, and the input y (the intensities) is not carried
 * over: the caller asked for one value per point, and the defect is that value.
 * Intensities stay reachable on the input wave, which the caller still holds.
 * @param {Float64Array} core
 * @param {number} mz
 * @returns {Float64Array}
 */
export function fkmd(core, mz) {
    const ptr0 = passArrayF64ToWasm0(core, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.fkmd(ptr0, len0, mz);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * L'arbre couvrant de poids minimal sur des points MESURÉS.
 *
 * `masses` doit être TRIÉ par masse croissante — c'est ce qui autorise l'arrêt
 * précoce de la boucle des paires, et le seul prérequis que la fonction ne
 * peut pas vérifier elle-même sans payer un tri qu'elle ne sera pas amenée à
 * faire. C'est donc un CONTRAT, et il est écrit ici parce qu'un contrat non
 * écrit est un bug qui n'apparaît qu'à l'écran.
 *
 * `intensities` sert au composant le plus intense, comme le `wavemax(roi1)`
 * d'Igor. `standards` sont des masses EN M/Z: la comparaison se fait donc dans
 * l'espace mesuré, et c'est à l'appelant de diviser par la charge —
 * `forest.js` le fait, à partir des briques du plan.
 *
 * `degree_max` plafonne le degré d'un sommet; `<= 0` ou non fini signifie
 * « aucun plafond », ce qui est le `degmax=inf` de `GrowForest`.
 *
 * `limit` est LA COUPURE: combien de candidats, dans l'ordre des poids
 * croissants, Kruskal est autorisé à consommer. `<= 0` les prend tous — c'est le
 * `GrowForest` d'Igor. C'est ici, et nulle part ailleurs, que la coupure agit:
 * l'arbre se construit par dessus un PRÉFIXE de la liste triée, donc changer la
 * coupure ne change que le nombre d'arêtes considérées, jamais leur ordre.
 * @param {Float64Array} masses
 * @param {Float64Array} intensities
 * @param {Float64Array} standards
 * @param {number} tolerance
 * @param {number} degree_max
 * @param {number} limit
 * @returns {Forest}
 */
export function forest_grow(masses, intensities, standards, tolerance, degree_max, limit) {
    const ptr0 = passArrayF64ToWasm0(masses, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(intensities, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(standards, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.forest_grow(ptr0, len0, ptr1, len1, ptr2, len2, tolerance, degree_max, limit);
    return Forest.__wrap(ret);
}

/**
 * @param {Float64Array} data
 * @param {number} n_samples
 * @param {number} max_components
 * @param {number} requested_k
 * @param {number} max_iter
 * @param {number} tolerance
 * @param {bigint} seed
 * @returns {Float64Array}
 */
export function gmm2d_em(data, n_samples, max_components, requested_k, max_iter, tolerance, seed) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.gmm2d_em(ptr0, len0, n_samples, max_components, requested_k, max_iter, tolerance, seed);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Accumulates every pair of peaks into a `nx` x `ny` grid of (slope, intercept),
 * spreading each vote over four neighbours rather than one cell.
 *
 * `defect` is the Kendrick defect (`m - round(m)`), computed by the caller:
 * the kernel does not decide what a defect is, it only uses the number.
 *
 * The output is FLAT and non-interleaved, the layout every kernel in this crate
 * uses:
 * `[grid (nx*ny), slope_min, slope_max, intercept_min, intercept_max,
 *   pairs_used, pair_slope (2 * survivors), pair_count]`.
 *
 * WHY THE SURVIVING PAIRS TRAVEL WITH THE GRID. Each pair carries BOTH numbers
 * the detection needs — the slope it voted for, and the mass gap `dm` it spans —
 * and the grid throws away everything but their sum. An earlier revision of this
 * kernel binned `dm` into a histogram instead, which was a LOSS and not a
 * compression: the histogram is global, so it says which steps occurred and not
 * which slope each of them voted for, and re-joining the two afterwards is a
 * guess. It also threw away the multiplicity that makes the transform worth
 * using — `C`, `C2`, `C3`, `C4` share one slope, so a single observed relation
 * gathers the votes of all of them.
 *
 * THE PAIRS THAT TRAVEL ARE THE ONES THAT VOTED. Only pairs inside the domain
 * reach the grid, so the plane is bounded by the domain rather than by n^2: a
 * narrow slope window keeps a small fraction of the pairs of a large peak list,
 * and the caller caps the rest with `keep`.
 * @param {Float64Array} mass
 * @param {Float64Array} defect
 * @param {Float64Array} intensity
 * @param {number} nx
 * @param {number} ny
 * @param {number} slope_min
 * @param {number} slope_max
 * @param {number} intercept_min
 * @param {number} intercept_max
 * @returns {Float64Array}
 */
export function hough_accumulate(mass, defect, intensity, nx, ny, slope_min, slope_max, intercept_min, intercept_max) {
    const ptr0 = passArrayF64ToWasm0(mass, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(defect, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(intensity, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.hough_accumulate(ptr0, len0, ptr1, len1, ptr2, len2, nx, ny, slope_min, slope_max, intercept_min, intercept_max);
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * The peak list a Hough accumulator needs: masses, their Kendrick defects, and
 * their intensities, sorted by rising mass and stripped of anything unusable.
 *
 * Exposed as its own step because it is a DECISION, not a detail: the caller
 * must be able to say how many peaks it fed in, because "there is no surface"
 * and "the peaks were all rejected" are different failures.
 * @param {Float64Array} core
 * @param {number} keep
 * @returns {Float64Array}
 */
export function hough_prepare(core, keep) {
    const ptr0 = passArrayF64ToWasm0(core, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.hough_prepare(ptr0, len0, keep);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Smooths a grid with a kernel whose SHAPE is estimated from the grid itself,
 * independently at every cell: the k nearest occupied neighbours give a local
 * mean and a local covariance, and the vote each neighbour casts is weighted by
 * that elliptical Gaussian rather than by an isotropic one.
 *
 * The anisotropy is the point. A relation that is narrow across the slope axis
 * and wide along the intercept axis is a LINE, and an isotropic kernel smears
 * it into a blob; the covariance recovers the line.
 * @param {Float64Array} grid
 * @param {number} nx
 * @param {number} ny
 * @param {number} neighbours
 * @param {number} bandwidth
 * @returns {Float64Array}
 */
export function hough_smooth(grid, nx, ny, neighbours, bandwidth) {
    const ptr0 = passArrayF64ToWasm0(grid, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.hough_smooth(ptr0, len0, nx, ny, neighbours, bandwidth);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * The whole transform: accumulate the pairs, then smooth with a locally
 * estimated kernel.
 *
 * Returns `[grid (nx*ny), slope_min, slope_max, intercept_min, intercept_max,
 * pairs_used, pair_slope (2 * survivors), pair_count]` — the same layout
 * `hough_accumulate` produces, so the caller slices it the same way whichever
 * of the two it calls.
 *
 * THE SMOOTHED GRID IS NOT THE ONLY THING THAT COMES BACK. The tail is copied
 * from the accumulation untouched, the voting pairs included: smoothing moves a
 * peak between cells, and a mass gap read off the smoothed grid would be the
 * gap of a blurred relation rather than the gap that actually voted.
 * @param {Float64Array} mass
 * @param {Float64Array} defect
 * @param {Float64Array} intensity
 * @param {number} nx
 * @param {number} ny
 * @param {number} slope_min
 * @param {number} slope_max
 * @param {number} intercept_min
 * @param {number} intercept_max
 * @param {number} neighbours
 * @param {number} bandwidth
 * @returns {Float64Array}
 */
export function hough_transform(mass, defect, intensity, nx, ny, slope_min, slope_max, intercept_min, intercept_max, neighbours, bandwidth) {
    const ptr0 = passArrayF64ToWasm0(mass, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(defect, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(intensity, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.hough_transform(ptr0, len0, ptr1, len1, ptr2, len2, nx, ny, slope_min, slope_max, intercept_min, intercept_max, neighbours, bandwidth);
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * Combined transform from raw core: prepare + accumulate + smooth in one call.
 * Avoids round-trip and data copying between separate WASM calls.
 *
 * Returns the same layout as `hough_transform` PLUS the slope profile (column sums)
 * and the point evidence appended at the end: [grid (nx*ny), slope_min, slope_max,
 * intercept_min, intercept_max, pairs_used, pair_slope (2 * survivors), pair_count,
 * slope_profile (nx), prepared_count, used_mask (n), pair_points (2 * survivors)]
 * where `used_mask` and `pair_points` are aligned with the ORIGINAL core points:
 * `used_mask[i]` is 1.0 when point i belongs to at least one pair that voted inside
 * the domain, and `pair_points[2*k], pair_points[2*k+1]` are the ORIGINAL indices
 * of the two points of voting pair k (same order as the `(slope, dm)` records).
 * The mask partitions the input points in the very order the caller handed them,
 * so no sorting has to be replayed by the node.
 * @param {Float64Array} core
 * @param {number} nx
 * @param {number} ny
 * @param {number} keep
 * @param {number} slope_min
 * @param {number} slope_max
 * @param {number} intercept_min
 * @param {number} intercept_max
 * @param {number} neighbours
 * @param {number} bandwidth
 * @returns {Float64Array}
 */
export function hough_transform_from_core(core, nx, ny, keep, slope_min, slope_max, intercept_min, intercept_max, neighbours, bandwidth) {
    const ptr0 = passArrayF64ToWasm0(core, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.hough_transform_from_core(ptr0, len0, nx, ny, keep, slope_min, slope_max, intercept_min, intercept_max, neighbours, bandwidth);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} data
 * @param {number} n_samples
 * @param {number} n_features
 * @param {number} n_clusters
 * @param {number} max_iter
 * @param {bigint} seed
 * @returns {Float64Array}
 */
export function kmeans_cluster(data, n_samples, n_features, n_clusters, max_iter, seed) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.kmeans_cluster(ptr0, len0, n_samples, n_features, n_clusters, max_iter, seed);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * The result of an encode: the file bytes and the names of any spectra that were
 * refused. Returned as a plain JS object so the worker can postMessage it
 * without a wasm-bindgen class (which would not survive structuredClone).
 * @param {any} input
 * @returns {any}
 */
export function mzml_encode(input) {
    const ret = wasm.mzml_encode(input);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} input
 * @returns {any}
 */
export function mzml_parse(input) {
    const ptr0 = passStringToWasm0(input, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.mzml_parse(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Parse a Bruker BAF acquisition from its three in-memory files.
 *
 * `baf`, `idx` and `xtr` are the contents of the `.baf`, `.baf_idx` and
 * `.baf_xtr` files. Returns either
 *   { spectrum: {mz, intensity}, maxima: {...}, metadata: [...], ... }
 * or, when `options.metadataOnly` is true,
 *   { metadata: [...], maxima: {...}, calibration: {...}, pointCount, ... }.
 * When `options.peakList` is true the result carries `peakList` (the 2500
 * peaks stored by the acquisition software) instead of the full profile.
 * @param {Uint8Array} baf
 * @param {Uint8Array} idx
 * @param {Uint8Array} xtr
 * @param {any} options
 * @returns {any}
 */
export function parse_bruker_baf(baf, idx, xtr, options) {
    const ptr0 = passArray8ToWasm0(baf, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(idx, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArray8ToWasm0(xtr, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.parse_bruker_baf(ptr0, len0, ptr1, len1, ptr2, len2, options);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Parse a Thermo .raw file and return centroid peaks for each scan.
 * Returns flat arrays for easy WASM/JS interop.
 * @param {Uint8Array} data
 * @param {any} options
 * @returns {any}
 */
export function parse_thermo_raw(data, options) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.parse_thermo_raw(ptr0, len0, options);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {Float64Array} data
 * @param {number} n_samples
 * @param {number} n_features
 * @param {number} n_components
 * @returns {Float64Array}
 */
export function pca_project(data, n_samples, n_features, n_components) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.pca_project(ptr0, len0, n_samples, n_features, n_components);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Computes 0D persistent homology on a 1D sequence of values (Y values).
 * Supports sublevel (default) and superlevel set filtration.
 * Returns a flat, non-interleaved vector with four contiguous blocks:
 * [births..., deaths..., birth_indices..., death_indices...].
 * @param {Float64Array} data
 * @param {string} mode
 * @returns {Float64Array}
 */
export function persistent_homology_0d(data, mode) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passStringToWasm0(mode, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.persistent_homology_0d(ptr0, len0, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * Computes one H0 interval per input point. `core` is canonical:
 * [x0..xN, y0..yN] for stride 2, or [y0..yN] for stride 1.
 * Superlevel activates points by decreasing Y; sublevel by increasing Y.
 * @param {Float64Array} core
 * @param {number} stride
 * @param {string} mode
 * @returns {PersistenceAnalysis}
 */
export function persistent_homology_0d_waves(core, stride, mode) {
    const ptr0 = passArrayF64ToWasm0(core, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passStringToWasm0(mode, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.persistent_homology_0d_waves(ptr0, len0, stride, ptr1, len1);
    return PersistenceAnalysis.__wrap(ret);
}

/**
 * @returns {string}
 */
export function sieve() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.sieve();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * @param {Float64Array} data
 * @param {number} n_samples
 * @param {number} n_features
 * @param {number} n_clusters
 * @param {number} sigma
 * @param {number} k_neighbors
 * @returns {Float64Array}
 */
export function spectral_cluster(data, n_samples, n_features, n_clusters, sigma, k_neighbors) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.spectral_cluster(ptr0, len0, n_samples, n_features, n_clusters, sigma, k_neighbors);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Applies the two bounds and returns the surviving points. This is a pure
 * primitive: it knows NOTHING about methods, parameters or guesses. Where the
 * bounds come from is the shell's business (trim_guess, or the user dragging a
 * cursor), which is what keeps the two roles from getting confused.
 * @param {Float64Array} core
 * @param {number} stride
 * @param {number} low_bound
 * @param {number} high_bound
 * @returns {TrimResult}
 */
export function trim_apply(core, stride, low_bound, high_bound) {
    const ptr0 = passArrayF64ToWasm0(core, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.trim_apply(ptr0, len0, stride, low_bound, high_bound);
    return TrimResult.__wrap(ret);
}

/**
 * Where the SELECTED method wants the low cursor to sit, as a single number.
 *
 * Deliberately returns one f64 and allocates nothing: the shell only needs the
 * threshold, and the previous design had it call the full trim and throw away
 * every kept point but that number - three vectors built, three clones out of
 * wasm, megabytes through postMessage, all discarded.
 *
 * An unknown method name falls back to passthrough (an infinite low bound),
 * so a stale front end still resolves its flow.
 * @param {Float64Array} core
 * @param {number} stride
 * @param {string} method
 * @param {number} k
 * @param {number} window
 * @param {number} threshold
 * @returns {number}
 */
export function trim_guess(core, stride, method, k, window, threshold) {
    const ptr0 = passArrayF64ToWasm0(core, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passStringToWasm0(method, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.trim_guess(ptr0, len0, stride, ptr1, len1, k, window, threshold);
    return ret;
}

/**
 * Histogram of the wave values, in the same "binned value / count" shape the
 * trimmer frame already draws. `scale` is "linear" (evenly spaced values) or
 * "log" (evenly spaced DECADES, i.e. log10 of the value).
 *
 * A linear histogram of a spectrum spanning five orders of magnitude is
 * useless: every bar piles into the first one and the rest is empty. Binning
 * evenly in log10 gives one bar per decade fraction, which is what makes the
 * distribution readable.
 *
 * In log mode the bar CENTRES are geometric means, so that a log-scaled value
 * axis spaces the bars evenly on screen. Non-positive values have no log10 and
 * are left out of the log histogram; `dropped` reports how many, so the shell
 * can say so instead of silently showing a distribution that does not add up.
 * @param {Float64Array} core
 * @param {number} stride
 * @param {number} bins
 * @param {string} scale
 * @returns {TrimHistogram}
 */
export function trim_histogram(core, stride, bins, scale) {
    const ptr0 = passArrayF64ToWasm0(core, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passStringToWasm0(scale, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.trim_histogram(ptr0, len0, stride, bins, ptr1, len1);
    return TrimHistogram.__wrap(ret);
}

/**
 * @param {number} n
 * @returns {Int32Array}
 */
export function zeros_matrix(n) {
    const ret = wasm.zeros_matrix(n);
    var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_boolean_get_5b446f51afd21013: function(arg0) {
            const v = arg0;
            const ret = typeof(v) === 'boolean' ? v : undefined;
            return isLikeNone(ret) ? 0xFFFFFF : ret ? 1 : 0;
        },
        __wbg___wbindgen_copy_to_typed_array_88899a52af046901: function(arg0, arg1, arg2) {
            new Uint8Array(arg2.buffer, arg2.byteOffset, arg2.byteLength).set(getArrayU8FromWasm0(arg0, arg1));
        },
        __wbg___wbindgen_debug_string_4687d8d8c2017d52: function(arg0, arg1) {
            const ret = debugString(arg1);
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_is_null_e343b7d08827ba72: function(arg0) {
            const ret = arg0 === null;
            return ret;
        },
        __wbg___wbindgen_is_undefined_8865fb403f8fe9d8: function(arg0) {
            const ret = arg0 === undefined;
            return ret;
        },
        __wbg___wbindgen_memory_caa4a6165639c8b5: function() {
            const ret = wasm.memory;
            return ret;
        },
        __wbg___wbindgen_number_get_2e0e7dee9f701a71: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'number' ? obj : undefined;
            getDataViewMemory0().setFloat64(arg0 + 8 * 1, isLikeNone(ret) ? 0 : ret, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, !isLikeNone(ret), true);
        },
        __wbg___wbindgen_string_get_0380ccaa2f57f0d9: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'string' ? obj : undefined;
            var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            var len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_throw_41e9ee4f547fc59a: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_buffer_c5bda078583effc1: function(arg0) {
            const ret = arg0.buffer;
            return ret;
        },
        __wbg_get_486a30fecec53662: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return ret;
        },
        __wbg_get_57c2e5b704173e74: function() { return handleError(function (arg0, arg1) {
            const ret = Reflect.get(arg0, arg1);
            return ret;
        }, arguments); },
        __wbg_instanceof_Float64Array_6b453db2f8fb0d8f: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Float64Array;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Object_9108547bac1f91b1: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Object;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_isArray_8c30efcbb219e2cb: function(arg0) {
            const ret = Array.isArray(arg0);
            return ret;
        },
        __wbg_length_0a535d686ab9ab83: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_c2836cec62fd1752: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_log_04593d3ff637a6e0: function(arg0) {
            console.log(arg0);
        },
        __wbg_new_1c499b98736d881b: function(arg0) {
            const ret = new Float32Array(arg0);
            return ret;
        },
        __wbg_new_424e7ac060a0582f: function() {
            const ret = new Object();
            return ret;
        },
        __wbg_new_84913ceb822f272b: function(arg0) {
            const ret = new Float64Array(arg0);
            return ret;
        },
        __wbg_new_9d3ab694c9e36496: function() {
            const ret = new Array();
            return ret;
        },
        __wbg_new_ddd7075a2aa149d7: function(arg0) {
            const ret = new Uint32Array(arg0);
            return ret;
        },
        __wbg_new_f3375b05b49ca4cb: function(arg0) {
            const ret = new Uint8Array(arg0);
            return ret;
        },
        __wbg_new_with_byte_offset_and_length_6e0f16f74ff694f8: function(arg0, arg1, arg2) {
            const ret = new Float64Array(arg0, arg1 >>> 0, arg2 >>> 0);
            return ret;
        },
        __wbg_new_with_byte_offset_and_length_ae71716dc4a8aa2f: function(arg0, arg1, arg2) {
            const ret = new Float32Array(arg0, arg1 >>> 0, arg2 >>> 0);
            return ret;
        },
        __wbg_new_with_byte_offset_and_length_b94cf21fc3054476: function(arg0, arg1, arg2) {
            const ret = new Uint32Array(arg0, arg1 >>> 0, arg2 >>> 0);
            return ret;
        },
        __wbg_new_with_byte_offset_and_length_c74776d039a72b10: function(arg0, arg1, arg2) {
            const ret = new Uint8Array(arg0, arg1 >>> 0, arg2 >>> 0);
            return ret;
        },
        __wbg_push_21bb9239c3345f03: function(arg0, arg1) {
            const ret = arg0.push(arg1);
            return ret;
        },
        __wbg_reading_new: function(arg0) {
            const ret = Reading.__wrap(arg0);
            return ret;
        },
        __wbg_set_4ea5383d55dc7b9d: function(arg0, arg1, arg2) {
            arg0.set(arg1, arg2 >>> 0);
        },
        __wbg_set_b332ac4f23f35c19: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = Reflect.set(arg0, arg1, arg2);
            return ret;
        }, arguments); },
        __wbindgen_generic_0000000000000001: function(arg0) {
            // Cast intrinsic for `F64 -> Externref`.
            const ret = arg0;
            return ret;
        },
        __wbindgen_generic_0000000000000002: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
    };
    return {
        __proto__: null,
        "./attribrustor_bg.js": import0,
    };
}

const CalibrationFitResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_calibrationfitresult_free(ptr, 1));
const DistributionFit2DResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_distributionfit2dresult_free(ptr, 1));
const DistributionFitResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_distributionfitresult_free(ptr, 1));
const ForestFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_forest_free(ptr, 1));
const PersistenceAnalysisFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_persistenceanalysis_free(ptr, 1));
const PersistenceClassificationFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_persistenceclassification_free(ptr, 1));
const RadioDecisionFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_radiodecision_free(ptr, 1));
const ReadingFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_reading_free(ptr, 1));
const TrimHistogramFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_trimhistogram_free(ptr, 1));
const TrimResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_trimresult_free(ptr, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function debugString(val) {
    // primitive types
    const type = typeof val;
    if (type == 'number' || type == 'boolean' || val == null) {
        return  `${val}`;
    }
    if (type == 'string') {
        return `"${val}"`;
    }
    if (type == 'symbol') {
        const description = val.description;
        if (description == null) {
            return 'Symbol';
        } else {
            return `Symbol(${description})`;
        }
    }
    if (type == 'function') {
        const name = val.name;
        if (typeof name == 'string' && name.length > 0) {
            return `Function(${name})`;
        } else {
            return 'Function';
        }
    }
    // objects
    if (Array.isArray(val)) {
        const length = val.length;
        let debug = '[';
        if (length > 0) {
            debug += debugString(val[0]);
        }
        for(let i = 1; i < length; i++) {
            debug += ', ' + debugString(val[i]);
        }
        debug += ']';
        return debug;
    }
    // Test for built-in
    const builtInMatches = /\[object ([^\]]+)\]/.exec(toString.call(val));
    let className;
    if (builtInMatches && builtInMatches.length > 1) {
        className = builtInMatches[1];
    } else {
        // Failed to match the standard '[object ClassName]'
        return toString.call(val);
    }
    if (className == 'Object') {
        // we're a user defined class or Object
        // JSON.stringify avoids problems with cycles, and is generally much
        // easier than looping through ownProperties of `val`.
        try {
            return 'Object(' + JSON.stringify(val) + ')';
        } catch (_) {
            return 'Object';
        }
    }
    // errors
    if (val instanceof Error) {
        return `${val.name}: ${val.message}\n${val.stack}`;
    }
    // TODO we could test for more things here, like `Set`s and `Map`s.
    return className;
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayI32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedFloat64ArrayMemory0 = null;
function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

let cachedInt32ArrayMemory0 = null;
function getInt32ArrayMemory0() {
    if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
        cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
    }
    return cachedInt32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedInt32ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('attribrustor_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
