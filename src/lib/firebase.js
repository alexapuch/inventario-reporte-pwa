import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import {
    getFirestore,
    initializeFirestore,
    connectFirestoreEmulator,
    persistentLocalCache,
    persistentSingleTabManager
} from 'firebase/firestore';
import { getStorage, connectStorageEmulator } from 'firebase/storage';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';

const PRODUCTION_CONFIG = {
    apiKey: "AIzaSyC7L404EeLxPcqS_gC2y1x7EAort1eS2bo",
    authDomain: "proteccioncivil-system.firebaseapp.com",
    projectId: "proteccioncivil-system",
    storageBucket: "proteccioncivil-system.firebasestorage.app",
    messagingSenderId: "1052210588116",
    appId: "1:1052210588116:web:79ae745c41741b2f98ce41",
    measurementId: "G-YZYL2VHS0G"
};

const envMode = import.meta.env.VITE_APP_ENV;
const useEmulatorsFlag = import.meta.env.VITE_USE_EMULATORS === 'true';

// En desarrollo local (vite dev), si no se indicó explícitamente 'staging', forzamos emuladores.
// En build de producción (!import.meta.env.DEV), jamás se permite caer en modo emulador.
export const APP_ENV =
    envMode === 'staging'
        ? 'staging'
        : (import.meta.env.DEV && (envMode === 'emulator' || useEmulatorsFlag || !envMode))
            ? 'emulator'
            : 'production';

let firebaseConfig;

if (APP_ENV === 'emulator') {
    const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID || 'demo-proteccioncivil-local';
    if (projectId === 'proteccioncivil-system') {
        throw new Error('Bloqueo de seguridad: el entorno de desarrollo no puede usar el proyecto de producción.');
    }
    firebaseConfig = {
        apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'demo-api-key',
        authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`,
        projectId,
        storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || `${projectId}.firebasestorage.app`,
        messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '000000000000',
        appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:000000000000:web:demo'
    };
} else if (APP_ENV === 'staging') {
    const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID;
    if (!projectId || projectId === 'proteccioncivil-system') {
        throw new Error('Bloqueo de seguridad: Staging debe usar un projectId independiente de producción.');
    }
    firebaseConfig = {
        apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
        authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
        projectId,
        storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
        messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
        appId: import.meta.env.VITE_FIREBASE_APP_ID
    };
} else {
    firebaseConfig = PRODUCTION_CONFIG;
}

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;

const isRemoteHttpsProxy =
    APP_ENV === 'emulator' &&
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = isRemoteHttpsProxy
    ? initializeFirestore(app, {
          host: `${window.location.hostname}:443`,
          ssl: true
      })
    : APP_ENV === 'emulator'
        ? getFirestore(app)
        : initializeFirestore(app, {
              localCache: persistentLocalCache({
                  tabManager: persistentSingleTabManager({ forceOwnership: true })
              })
          });
export const storage = getStorage(app);
export const functions = getFunctions(app);

if (APP_ENV === 'emulator') {
    if (isRemoteHttpsProxy) {
        connectAuthEmulator(auth, window.location.origin, { disableWarnings: true });
        connectStorageEmulator(storage, window.location.hostname, 443);
        storage._protocol = 'https';
        connectFunctionsEmulator(functions, window.location.hostname, 443);
        functions.emulatorOrigin = window.location.origin;
    } else {
        connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
        connectFirestoreEmulator(db, '127.0.0.1', 8080);
        connectStorageEmulator(storage, '127.0.0.1', 9199);
        connectFunctionsEmulator(functions, '127.0.0.1', 5001);
    }
}

/**
 * Verifica que los emuladores locales estén activos cuando APP_ENV === 'emulator'.
 * Evita que la app intente operar sin emuladores o caiga silenciosamente en otro entorno.
 */
export async function verifyEmulatorsAvailable() {
    if (APP_ENV !== 'emulator') {
        return { ok: true };
    }

    if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
            const res = await fetch('/__emu-health', { signal: controller.signal });
            clearTimeout(timer);
            const data = await res.json();
            if (!res.ok || !data.ok) {
                return {
                    ok: false,
                    error: data.error || 'Emuladores de Firebase no disponibles en la PC.'
                };
            }
            return { ok: true };
        } catch {
            clearTimeout(timer);
            return {
                ok: false,
                error: 'No se pudo verificar el estado de los emuladores desde el proxy HTTPS.'
            };
        }
    }

    const endpoints = [
        { name: 'Auth (9099)', url: 'http://127.0.0.1:9099/' },
        { name: 'Firestore (8080)', url: 'http://127.0.0.1:8080/' },
        { name: 'Storage (9199)', url: 'http://127.0.0.1:9199/' }
    ];

    for (const ep of endpoints) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        try {
            await fetch(ep.url, { mode: 'no-cors', signal: controller.signal });
            clearTimeout(timer);
        } catch {
            clearTimeout(timer);
            return {
                ok: false,
                error: `No se pudo conectar con el emulador de ${ep.name}. Inicia los emuladores con "npm run emulators" antes de usar el entorno de desarrollo.`
            };
        }
    }

    return { ok: true };
}
