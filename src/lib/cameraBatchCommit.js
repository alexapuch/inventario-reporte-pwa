import { storage } from './firebase';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { compressImage } from './compressImage';
import { savePendingUpload } from './offlineStorage';
import { dataUrlToFile } from './cameraQueueStorage';
import { ITEM_STATUSES, SPECIAL_ZONE_CHANGE } from '../data/constants';

// Registro en memoria de subidas en curso para evitar duplicar trabajo si se confirma antes de terminar
const inFlightUploads = new Map();

/**
 * Ejecuta tareas asíncronas con un límite máximo de concurrencia.
 */
async function runWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let nextIndex = 0;

    async function runner() {
        while (nextIndex < items.length) {
            const current = nextIndex++;
            results[current] = await worker(items[current], current);
        }
    }

    const workers = Array.from({ length: Math.min(limit, items.length) }, () => runner());
    await Promise.all(workers);
    return results;
}

function withTimeout(promise, ms, label) {
    return Promise.race([
        promise,
        new Promise((_, reject) =>
            setTimeout(() => reject(new Error(`Tiempo agotado (${label})`)), ms)
        )
    ]);
}

/**
 * Sube una captura a Firebase Storage (con deduplicación de promesas en vuelo).
 */
async function uploadToStorageOnly(capture, storagePath) {
    if (capture.uploadedUrl) {
        return capture.uploadedUrl;
    }

    if (inFlightUploads.has(capture.captureId)) {
        return inFlightUploads.get(capture.captureId);
    }

    const promise = (async () => {
        const rawFile = await dataUrlToFile(capture.dataUrl, `cam_${capture.captureId}.jpg`);
        let fileToUpload = rawFile;

        const alreadyOptimized =
            capture.precompressed ||
            (rawFile.type === 'image/jpeg' && rawFile.size <= 600 * 1024);

        if (!alreadyOptimized) {
            try {
                fileToUpload = await withTimeout(
                    compressImage(rawFile),
                    12000,
                    'compresión de imagen'
                );
            } catch (err) {
                console.warn('[cameraBatchCommit] Error/timeout al comprimir, usando original:', err);
            }
        }

        const storageRef = ref(storage, storagePath);
        const snapshot = await withTimeout(
            uploadBytes(storageRef, fileToUpload, {
                contentType: fileToUpload.type || 'image/jpeg'
            }),
            25000,
            'subida a Storage'
        );
        const downloadUrl = await withTimeout(
            getDownloadURL(snapshot.ref),
            10000,
            'obtener URL'
        );
        return downloadUrl;
    })();

    inFlightUploads.set(capture.captureId, promise);
    try {
        return await promise;
    } finally {
        inFlightUploads.delete(capture.captureId);
    }
}

/**
 * Pre-sube silenciosamente una foto en segundo plano mientras el usuario sigue tomando o clasificando.
 */
export async function preUploadCapture(capture) {
    if (!capture || capture.uploadedUrl || !navigator.onLine) {
        return capture?.uploadedUrl || null;
    }
    const storagePath = `evidence/${capture.zoneName}/cam_${capture.captureId.slice(0, 8)}_${capture.createdAt}.jpeg`;
    return uploadToStorageOnly(capture, storagePath);
}

/**
 * Elimina silenciosamente de Storage una foto pre-subida si el usuario la descartó antes de confirmar.
 */
export function discardPreUploadedUrl(url) {
    if (!url || typeof url !== 'string' || url.startsWith('PENDING_OFFLINE|')) return;
    try {
        const fileRef = ref(storage, url);
        deleteObject(fileRef).catch(() => {});
    } catch {}
}

/**
 * Sube una captura (si no ha sido pre-subida ya) y devuelve su URL o marcador PENDING_OFFLINE.
 */
async function uploadSingleCapture(capture, targetItemId, photoIndex, forceOffline = false) {
    if (capture.uploadedUrl) {
        return capture.uploadedUrl;
    }

    if (forceOffline || !navigator.onLine) {
        const rawFile = await dataUrlToFile(capture.dataUrl, `cam_${capture.captureId}.jpg`);
        await savePendingUpload(targetItemId, photoIndex, capture.zoneName, rawFile);
        const localUrl = URL.createObjectURL(rawFile);
        return `PENDING_OFFLINE|${localUrl}`;
    }

    const timestamp = Date.now();
    const storagePath = `evidence/${capture.zoneName}/${targetItemId}/${photoIndex}_${timestamp}_${capture.captureId.slice(0, 8)}.jpeg`;
    return uploadToStorageOnly(capture, storagePath);
}

/**
 * Fusiona resultados ya subidos sobre cualquier arreglo de checklists (fresco desde transacción Firestore).
 */
export function mergeUploadedResultsIntoChecklists(existingChecklists, uploadedResults, zoneName) {
    const nextChecklists = (existingChecklists || []).map((item) => ({
        ...item,
        photos: Array.isArray(item.photos) ? [...item.photos] : []
    }));

    for (const res of uploadedResults) {
        if (!res || !res.url) continue;
        const { validDetections, url } = res;

        for (const det of validDetections) {
            // Modo Observación / CAMBIOS A REALIZAR: crea ítems secuenciales (CAMBIO 1, CAMBIO 2... o OBSERVACIÓN 1...)
            if (det.isObservation) {
                const isChangeZone = zoneName === SPECIAL_ZONE_CHANGE;
                const prefix = isChangeZone ? 'CAMBIO' : 'OBSERVACIÓN';
                const notesTrimmed = (det.notes || '').trim();

                if (det.sameUnitAsPrevious) {
                    const lastSameZoneIdx = [...nextChecklists]
                        .reverse()
                        .findIndex((i) => i.location === zoneName && i.name?.startsWith(prefix));
                    if (lastSameZoneIdx !== -1) {
                        const actualIdx = nextChecklists.length - 1 - lastSameZoneIdx;
                        const target = nextChecklists[actualIdx];
                        if (!target.photos.includes(url)) {
                            target.photos.push(url);
                        }
                        if (notesTrimmed) {
                            target.notes = target.notes
                                ? `${target.notes}\n${notesTrimmed}`
                                : notesTrimmed;
                        }
                        continue;
                    }
                }

                const existingCountInZone = nextChecklists.filter((i) => i.location === zoneName).length;
                const customTitleTrimmed = (det.customTitle || '').trim();
                const itemName = customTitleTrimmed || `${prefix} ${existingCountInZone + 1}`;

                nextChecklists.push({
                    id: crypto.randomUUID(),
                    categoryId: 'signage',
                    name: itemName,
                    location: zoneName,
                    type: null,
                    count: 1,
                    status: isChangeZone ? ITEM_STATUSES.BAD : ITEM_STATUSES.REGULAR,
                    notes: notesTrimmed,
                    photos: [url]
                });
                continue;
            }

            const statusVal = det.itemStatus || ITEM_STATUSES.GOOD;
            const typeVal = det.type || null;
            const notesTrimmed = (det.notes || '').trim();

            const existingIdx = nextChecklists.findIndex(
                (i) =>
                    i.location === zoneName &&
                    i.name === det.name &&
                    i.status === statusVal &&
                    (i.type || null) === typeVal
            );

            if (existingIdx !== -1) {
                const target = nextChecklists[existingIdx];
                if (!target.photos.includes(url)) {
                    target.photos.push(url);
                    if (!det.sameUnitAsPrevious) {
                        target.count = (target.count || 0) + 1;
                    }
                }
                if (notesTrimmed) {
                    target.notes = target.notes
                        ? `${target.notes}\n${notesTrimmed}`
                        : notesTrimmed;
                }
            } else {
                nextChecklists.push({
                    id: crypto.randomUUID(),
                    categoryId: det.categoryId,
                    name: det.name,
                    location: zoneName,
                    type: typeVal,
                    count: 1,
                    status: statusVal,
                    notes: notesTrimmed,
                    photos: [url]
                });
            }
        }
    }

    return nextChecklists;
}

/**
 * Sube las capturas en paralelo y devuelve tanto los resultados subidos (para transacción atómica)
 * como updatedChecklists (respaldo).
 */
export async function commitCameraCaptures({
    captures,
    existingChecklists,
    zoneName,
    onProgress,
    forceOffline = false
}) {
    const validCaptures = captures.filter(
        (c) =>
            Array.isArray(c.detections) &&
            c.detections.some((d) => d.isObservation ? Boolean((d.notes || '').trim()) : Boolean(d.categoryId && d.name))
    );

    if (validCaptures.length === 0) {
        return { updatedChecklists: existingChecklists, uploadedResults: [], committedCaptureIds: [] };
    }

    const nextChecklists = existingChecklists.map((item) => ({
        ...item,
        photos: Array.isArray(item.photos) ? [...item.photos] : []
    }));

    const uploadTasks = [];
    const pendingItemIdsByKey = new Map();
    const pendingPhotoCountByItemId = new Map();

    for (const capture of validCaptures) {
        const validDetections = capture.detections.filter((d) =>
            d.isObservation ? Boolean((d.notes || '').trim()) : Boolean(d.categoryId && d.name)
        );
        if (validDetections.length === 0) continue;

        const firstDet = validDetections[0];
        if (firstDet.isObservation) {
            uploadTasks.push({
                capture,
                validDetections,
                primaryItemId: crypto.randomUUID(),
                primaryPhotoIndex: 0
            });
            continue;
        }
        const statusVal = firstDet.itemStatus || ITEM_STATUSES.GOOD;
        const typeVal = firstDet.type || null;
        const matchKey = `${zoneName}|${firstDet.name}|${statusVal}|${typeVal || ''}`;

        const primaryIdx = nextChecklists.findIndex(
            (i) =>
                i.location === zoneName &&
                i.name === firstDet.name &&
                i.status === statusVal &&
                (i.type || null) === typeVal
        );

        let primaryItemId;
        let basePhotoCount;
        if (primaryIdx !== -1) {
            primaryItemId = nextChecklists[primaryIdx].id;
            basePhotoCount = nextChecklists[primaryIdx].photos.length;
        } else {
            if (!pendingItemIdsByKey.has(matchKey)) {
                pendingItemIdsByKey.set(matchKey, crypto.randomUUID());
            }
            primaryItemId = pendingItemIdsByKey.get(matchKey);
            basePhotoCount = 0;
        }

        const extraOffset = pendingPhotoCountByItemId.get(primaryItemId) || 0;
        const primaryPhotoIndex = basePhotoCount + extraOffset;
        pendingPhotoCountByItemId.set(primaryItemId, extraOffset + 1);

        uploadTasks.push({
            capture,
            validDetections,
            primaryItemId,
            primaryPhotoIndex
        });
    }

    let completed = 0;
    const uploadedResults = await runWithConcurrency(uploadTasks, 5, async (task) => {
        const url = await uploadSingleCapture(
            task.capture,
            task.primaryItemId,
            task.primaryPhotoIndex,
            forceOffline
        );
        if (!url) {
            throw new Error(`No se obtuvo URL para la foto ${task.capture.captureId}`);
        }
        completed++;
        if (onProgress) {
            onProgress(completed, uploadTasks.length);
        }
        return { ...task, url };
    });

    const committedCaptureIds = uploadedResults
        .filter((r) => r && r.url)
        .map((r) => r.capture.captureId);

    if (committedCaptureIds.length !== uploadTasks.length) {
        throw new Error(
            `Solo se procesaron ${committedCaptureIds.length} de ${uploadTasks.length} fotografías. Intenta nuevamente.`
        );
    }

    const updatedChecklists = mergeUploadedResultsIntoChecklists(
        existingChecklists,
        uploadedResults,
        zoneName
    );

    return {
        updatedChecklists,
        uploadedResults,
        committedCaptureIds
    };
}
