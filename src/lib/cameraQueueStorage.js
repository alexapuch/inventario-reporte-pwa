import { openDB } from 'idb';

const DB_NAME = 'smart-camera-db';
const DB_VERSION = 1;
const STORE_NAME = 'captured-photos';

async function getCameraDB() {
    return openDB(DB_NAME, DB_VERSION, {
        upgrade(db) {
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, { keyPath: 'captureId' });
                store.createIndex('by_company_zone', ['companyId', 'zoneName']);
            }
        }
    });
}

/**
 * Convierte un Blob/File a DataURL para persistencia segura en IndexedDB (compatible con iOS Safari).
 */
export function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = (err) => reject(err);
        reader.readAsDataURL(blob);
    });
}

/**
 * Reconstruye un File JPEG a partir de un DataURL guardado en IndexedDB.
 */
export async function dataUrlToFile(dataUrl, fileName = 'capture.jpg') {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    return new File([blob], fileName, { type: blob.type || 'image/jpeg' });
}

/**
 * Guarda o actualiza una captura en IndexedDB.
 */
export async function saveCameraCapture(record) {
    const db = await getCameraDB();
    await db.put(STORE_NAME, record);
    return record;
}

/**
 * Obtiene todas las capturas pendientes para una empresa y zona, ordenadas cronológicamente.
 */
export async function getCameraCaptures(companyId, zoneName) {
    const db = await getCameraDB();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const index = tx.store.index('by_company_zone');
    const items = await index.getAll([companyId, zoneName]);
    return items.sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Elimina una captura específica de IndexedDB.
 */
export async function removeCameraCapture(captureId) {
    const db = await getCameraDB();
    await db.delete(STORE_NAME, captureId);
}

/**
 * Elimina múltiples capturas ya confirmadas en el inventario.
 */
export async function removeCameraCaptures(captureIds) {
    if (!captureIds || captureIds.length === 0) return;
    const db = await getCameraDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    for (const id of captureIds) {
        await tx.store.delete(id);
    }
    await tx.done;
}
