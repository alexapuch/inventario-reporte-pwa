import React from 'react';
import { APP_ENV, FIREBASE_PROJECT_ID } from '../../lib/firebase';

export function EnvironmentBanner() {
    if (APP_ENV === 'production') {
        return null;
    }

    const isEmulator = APP_ENV === 'emulator';

    return (
        <div
            className={`w-full px-4 py-1.5 text-xs font-bold tracking-wide text-center text-white shadow-sm print:hidden ${
                isEmulator ? 'bg-amber-600' : 'bg-purple-700'
            }`}
            role="status"
            aria-live="polite"
        >
            {isEmulator
                ? `ENTORNO LOCAL (EMULADORES) — Proyecto: ${FIREBASE_PROJECT_ID} — Sin conexión a producción`
                : `ENTORNO STAGING (PRUEBAS) — Proyecto: ${FIREBASE_PROJECT_ID} — Solo datos ficticios`}
        </div>
    );
}
