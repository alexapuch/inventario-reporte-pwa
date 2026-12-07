import { CATALOG_ITEMS } from '../data/constants';

/**
 * Formatea el nombre visible de un elemento con su subtipo si existe.
 */
export function formatClassificationLabel(det) {
    if (!det || !det.name) return '';
    return det.type ? `${det.name} ${det.type}` : det.name;
}

/**
 * Verifica si una captura tiene todas sus detecciones completamente clasificadas.
 */
export function isCaptureComplete(capture) {
    if (!capture || !Array.isArray(capture.detections) || capture.detections.length === 0) {
        return false;
    }
    return capture.detections.every((d) => {
        if (d.isObservation) {
            return Boolean((d.notes || '').trim());
        }
        return Boolean(d.categoryId && d.name && d.itemStatus);
    });
}

/**
 * Valida que una clasificación pertenezca estrictamente al catálogo existente.
 */
function isValidCatalogEntry(categoryId, name, type = null) {
    const list = CATALOG_ITEMS[categoryId];
    if (!Array.isArray(list)) return false;
    const found = list.find((item) => item.name === name);
    if (!found) return false;
    if (type && found.requiresType && Array.isArray(found.options)) {
        return found.options.includes(type);
    }
    return true;
}

/**
 * Obtiene entre 4 y 6 elementos recientes/frecuentes del catálogo,
 * priorizando los más usados dentro de la zona actual.
 */
export function getQuickFrequentItems({ checklists = [], zoneName = '', recentItems = [], limit = 6 }) {
    const scoreMap = new Map();

    const addScore = (categoryId, name, type, weight) => {
        if (!isValidCatalogEntry(categoryId, name, type)) return;
        const normalizedType = type || null;
        const key = `${categoryId}|${name}|${normalizedType || ''}`;
        const existing = scoreMap.get(key);
        if (existing) {
            existing.score += weight;
        } else {
            scoreMap.set(key, {
                categoryId,
                name,
                type: normalizedType,
                label: formatClassificationLabel({ name, type: normalizedType }),
                score: weight
            });
        }
    };

    // 1. Recientes en la sesión actual de cámara (máxima prioridad de recencia)
    recentItems.forEach((item, idx) => {
        addScore(item.categoryId, item.name, item.type, 10 - idx);
    });

    // 2. Frecuentes en el inventario: peso 3 si es la zona actual, peso 1 en otras zonas
    (checklists || []).forEach((item) => {
        const weight = item.location === zoneName ? 3 : 1;
        addScore(item.categoryId, item.name, item.type || null, weight);
    });

    const ranked = Array.from(scoreMap.values()).sort((a, b) => b.score - a.score);

    // 3. Si hay menos de 4 elementos en historial, completar con elementos base del catálogo
    const fallbackDefaults = [
        { categoryId: 'equipment', name: 'Extintor', type: 'PQS' },
        { categoryId: 'signage', name: 'Ruta de Evacuación', type: null },
        { categoryId: 'signage', name: 'Salida de Emergencia', type: null },
        { categoryId: 'equipment', name: 'Detector de Humo', type: null },
        { categoryId: 'equipment', name: 'Lámpara de Emergencia', type: null },
        { categoryId: 'signage', name: 'Señal de Extintor', type: null }
    ];

    for (const def of fallbackDefaults) {
        if (ranked.length >= Math.max(4, Math.min(limit, 6))) break;
        const key = `${def.categoryId}|${def.name}|${def.type || ''}`;
        if (!scoreMap.has(key)) {
            ranked.push({
                ...def,
                label: formatClassificationLabel(def),
                score: 0
            });
            scoreMap.set(key, true);
        }
    }

    return ranked.slice(0, limit);
}
