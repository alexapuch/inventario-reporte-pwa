import { storage } from './firebase';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { compressImage } from './compressImage';
import { savePendingUpload } from './offlineStorage';
import { dataUrlToFile, saveCameraCapture } from './cameraQueueStorage';
import { ITEM_STATUSES } from '../data/constants';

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
 * Sube una captura (si no ha sido subida ya) y devuelve su URL o marcador PENDING_OFFLINE.
 * Respeta idempotencia: si capture.uploadedUrl ya existe, la reutiliza.
 */
async function uploadSingleCapture(capture, targetItemId, photoIndex) {
    if (capture.uploadedUrl) {
        return capture.uploadedUrl;
    }

    const rawFile = await dataUrlToFile(capture.dataUrl, `cam_${capture.captureId}.jpg`);
    let fileToUpload = rawFile;

    // Evitar recomprimir en iOS Safari si la captura ya viene optimizada del canvas o pesa <= 600KB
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

    if (!navigator.onLine) {
        await savePendingUpload(targetItemId, photoIndex, capture.zoneName, fileToUpload);
        const localUrl = URL.createObjectURL(fileToUpload);
        return `PENDING_OFFLINE|${localUrl}`;
    }

    const timestamp = Date.now();
    const storagePath = `evidence/${capture.zoneName}/${targetItemId}/${photoIndex}_${timestamp}_${capture.captureId.slice(0, 8)}.jpeg`;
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

    // Guardar URL en IndexedDB para evitar duplicados si el usuario reintenta
    await saveCameraCapture({
        ...capture,
        status: 'uploaded',
        uploadedUrl: downloadUrl
    });

    return downloadUrl;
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
    onProgress
}) {
    const validCaptures = captures.filter(
        (c) => Array.isArray(c.detections) && c.detections.some((d) => d.categoryId && d.name)
    );

    if (validCaptures.length === 0) {
        return { updatedChecklists: existingChecklists, uploadedResults: [], committedCaptureIds: [] };
    }

    const nextChecklists = existingChecklists.map((item) => ({
        ...item,
        photos: Array.isArray(item.photos) ? [...item.photos] : []
    }));

    const uploadTasks = [];

    for (const capture of validCaptures) {
        const validDetections = capture.detections.filter((d) => d.categoryId && d.name);
        if (validDetections.length === 0) continue;

        const firstDet = validDetections[0];
        const statusVal = firstDet.itemStatus || ITEM_STATUSES.GOOD;
        const typeVal = firstDet.type || null;

        const primaryIdx = nextChecklists.findIndex(
            (i) =>
                i.location === zoneName &&
                i.name === firstDet.name &&
                i.status === statusVal &&
                (i.type || null) === typeVal
        );

        const primaryItemId =
            primaryIdx !== -1 ? nextChecklists[primaryIdx].id : crypto.randomUUID();
        const primaryPhotoIndex =
            primaryIdx !== -1 ? nextChecklists[primaryIdx].photos.length : 0;

        uploadTasks.push({
            capture,
            validDetections,
            primaryItemId,
            primaryPhotoIndex
        });
    }

    let completed = 0;
    const uploadedResults = await runWithConcurrency(uploadTasks, 3, async (task) => {
        const url = await uploadSingleCapture(
            task.capture,
            task.primaryItemId,
            task.primaryPhotoIndex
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
