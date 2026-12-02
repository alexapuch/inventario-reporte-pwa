import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
    X, Camera, Trash2, Plus, Check, AlertCircle, ImagePlus, Loader2, Layers, WifiOff
} from 'lucide-react';
import { DEFAULT_CATEGORIES, CATALOG_ITEMS, ITEM_STATUSES, STATUS_LABELS } from '../../data/constants';
import {
    blobToDataUrl,
    saveCameraCapture,
    getCameraCaptures,
    removeCameraCapture,
    removeCameraCaptures
} from '../../lib/cameraQueueStorage';
import { commitCameraCaptures } from '../../lib/cameraBatchCommit';

const createEmptyDetection = () => ({
    id: crypto.randomUUID(),
    categoryId: '',
    name: '',
    type: null,
    itemStatus: '',
    notes: '',
    sameUnitAsPrevious: false
});

export function ContinuousCameraModal({ isOpen, onClose, company, zoneName, onUpdateCompany }) {
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const streamRef = useRef(null);
    const fileInputRef = useRef(null);

    const [cameraError, setCameraError] = useState('');
    const [cameraReady, setCameraReady] = useState(false);
    const [flashActive, setFlashActive] = useState(false);

    const [captures, setCaptures] = useState([]);
    const [previewCapture, setPreviewCapture] = useState(null);

    const [isCommitting, setIsCommitting] = useState(false);
    const [commitProgress, setCommitProgress] = useState({ done: 0, total: 0 });
    const [isOnline, setIsOnline] = useState(
        typeof navigator !== 'undefined' ? navigator.onLine : true
    );

    // Monitorear estado de red
    useEffect(() => {
        const handleOnline = () => setIsOnline(true);
        const handleOffline = () => setIsOnline(false);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);

    // Cargar capturas pendientes de IndexedDB al abrir
    useEffect(() => {
        if (!isOpen || !company?.id || !zoneName) return;
        let mounted = true;
        getCameraCaptures(company.id, zoneName)
            .then((saved) => {
                if (mounted) setCaptures(saved);
            })
            .catch((err) => console.error('[ContinuousCameraModal] Error cargando IDB:', err));
        return () => {
            mounted = false;
        };
    }, [isOpen, company?.id, zoneName]);

    // Iniciar / detener cámara trasera (compatible iOS Safari)
    const stopStream = useCallback(() => {
        if (streamRef.current) {
            streamRef.current.getTracks().forEach((t) => t.stop());
            streamRef.current = null;
        }
        setCameraReady(false);
    }, []);

    useEffect(() => {
        if (!isOpen) {
            stopStream();
            return;
        }

        let cancelled = false;
        setCameraError('');

        async function startCamera() {
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                setCameraError('Tu navegador no soporta cámara integrada. Usa el botón "Galería / Archivo".');
                return;
            }
            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: {
                        facingMode: { ideal: 'environment' },
                        width: { ideal: 1920 },
                        height: { ideal: 1080 }
                    },
                    audio: false
                });
                if (cancelled) {
                    stream.getTracks().forEach((t) => t.stop());
                    return;
                }
                streamRef.current = stream;
                if (videoRef.current) {
                    videoRef.current.srcObject = stream;
                    await videoRef.current.play().catch(() => {});
                }
                setCameraReady(true);
            } catch (err) {
                console.warn('[ContinuousCameraModal] getUserMedia error:', err);
                if (!cancelled) {
                    setCameraError(
                        'No se pudo abrir la cámara en vivo. Verifica permisos en Safari o usa "Galería / Archivo".'
                    );
                }
            }
        }

        startCamera();
        return () => {
            cancelled = true;
            stopStream();
        };
    }, [isOpen, stopStream]);

    // Captura continua instantánea desde el visor
    const handleCaptureFrame = async () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas || !cameraReady) return;

        const w = video.videoWidth || 1280;
        const h = video.videoHeight || 720;
        canvas.width = w;
        canvas.height = h;

        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, w, h);

        // Feedback visual y táctil inmediato
        setFlashActive(true);
        setTimeout(() => setFlashActive(false), 120);
        if (navigator.vibrate) {
            try { navigator.vibrate(25); } catch {}
        }

        canvas.toBlob(
            async (blob) => {
                if (!blob) return;
                const dataUrl = await blobToDataUrl(blob);
                const record = {
                    captureId: crypto.randomUUID(),
                    companyId: company.id,
                    zoneName,
                    createdAt: Date.now(),
                    dataUrl,
                    status: 'pending_review',
                    uploadedUrl: null,
                    detections: [createEmptyDetection()]
                };
                await saveCameraCapture(record);
                setCaptures((prev) => [...prev, record]);
            },
            'image/jpeg',
            0.92
        );
    };

    // Fallback: agregar fotos desde archivo/galería/cámara nativa
    const handleFallbackFiles = async (e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        if (files.length === 0) return;

        for (const file of files) {
            const dataUrl = await blobToDataUrl(file);
            const record = {
                captureId: crypto.randomUUID(),
                companyId: company.id,
                zoneName,
                createdAt: Date.now(),
                dataUrl,
                status: 'pending_review',
                uploadedUrl: null,
                detections: [createEmptyDetection()]
            };
            await saveCameraCapture(record);
            setCaptures((prev) => [...prev, record]);
        }
    };

    const updateCaptureRecord = async (captureId, updater) => {
        let updatedRecord = null;
        setCaptures((prev) =>
            prev.map((c) => {
                if (c.captureId !== captureId) return c;
                updatedRecord = updater(c);
                return updatedRecord;
            })
        );
        if (updatedRecord) {
            await saveCameraCapture(updatedRecord);
        }
    };

    const handleDetectionChange = async (captureId, detId, patch) => {
        await updateCaptureRecord(captureId, (c) => ({
            ...c,
            detections: c.detections.map((d) => (d.id === detId ? { ...d, ...patch } : d))
        }));
    };

    const handleAddDetection = async (captureId) => {
        await updateCaptureRecord(captureId, (c) => ({
            ...c,
            detections: [...c.detections, createEmptyDetection()]
        }));
    };

    const handleRemoveDetection = async (captureId, detId) => {
        await updateCaptureRecord(captureId, (c) => ({
            ...c,
            detections: c.detections.filter((d) => d.id !== detId)
        }));
    };

    const handleDeleteCapture = async (captureId) => {
        await removeCameraCapture(captureId);
        setCaptures((prev) => prev.filter((c) => c.captureId !== captureId));
    };

    const readyCount = captures.filter(
        (c) => Array.isArray(c.detections) && c.detections.some((d) => d.categoryId && d.name && d.itemStatus)
    ).length;

    const incompleteCount = captures.length - readyCount;

    const handleConfirmAll = async () => {
        const readyCaptures = captures.filter(
            (c) => Array.isArray(c.detections) && c.detections.some((d) => d.categoryId && d.name && d.itemStatus)
        );
        if (readyCaptures.length === 0) {
            alert('Asigna al menos categoría, elemento y estado a una fotografía antes de confirmar.');
            return;
        }

        if (
            incompleteCount > 0 &&
            !window.confirm(
                `Hay ${incompleteCount} foto(s) sin clasificar completamente. Se incorporarán las ${readyCount} clasificadas y las pendientes seguirán guardadas en esta zona. ¿Continuar?`
            )
        ) {
            return;
        }

        setIsCommitting(true);
        setCommitProgress({ done: 0, total: readyCaptures.length });

        try {
            const { updatedChecklists, committedCaptureIds } = await commitCameraCaptures({
                captures: readyCaptures,
                existingChecklists: company.checklists || [],
                zoneName,
                onProgress: (done, total) => setCommitProgress({ done, total })
            });

            await onUpdateCompany({
                ...company,
                checklists: updatedChecklists
            });

            await removeCameraCaptures(committedCaptureIds);
            setCaptures((prev) => prev.filter((c) => !committedCaptureIds.includes(c.captureId)));

            if (committedCaptureIds.length === captures.length) {
                onClose();
            }
        } catch (err) {
            console.error('[ContinuousCameraModal] Error al incorporar capturas:', err);
            alert('Error al guardar capturas: ' + err.message);
        } finally {
            setIsCommitting(false);
        }
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-50 bg-slate-950 text-white flex flex-col overflow-hidden">
            {/* Header compacto */}
            <header className="flex items-center justify-between px-4 py-2.5 bg-slate-900 border-b border-slate-800 shrink-0">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-blue-400">
                            Cámara Continua
                        </span>
                        {!isOnline && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                                <WifiOff size={10} /> Sin red (guardado local)
                            </span>
                        )}
                    </div>
                    <h3 className="text-sm font-bold truncate">{zoneName}</h3>
                </div>

                <div className="flex items-center gap-2">
                    <span className="px-2.5 py-1 rounded-full bg-slate-800 text-xs font-bold text-slate-200">
                        {captures.length} {captures.length === 1 ? 'foto' : 'fotos'}
                    </span>
                    <button
                        onClick={onClose}
                        disabled={isCommitting}
                        className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-50"
                        aria-label="Cerrar cámara"
                    >
                        <X size={20} />
                    </button>
                </div>
            </header>

            {/* Visor de cámara (parte superior fija) */}
            <div className="relative bg-black shrink-0 h-[38vh] min-h-[220px] max-h-[360px] flex items-center justify-center overflow-hidden">
                {cameraError ? (
                    <div className="p-6 text-center max-w-sm space-y-3">
                        <AlertCircle className="mx-auto text-amber-400" size={32} />
                        <p className="text-xs text-slate-300">{cameraError}</p>
                        <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
                        >
                            <ImagePlus size={18} /> Usar Galería / Cámara nativa
                        </button>
                    </div>
                ) : (
                    <>
                        <video
                            ref={videoRef}
                            autoPlay
                            playsInline
                            muted
                            className="w-full h-full object-cover"
                        />
                        {flashActive && (
                            <div className="absolute inset-0 bg-white/70 pointer-events-none transition-opacity duration-100" />
                        )}
                    </>
                )}

                <canvas ref={canvasRef} className="hidden" />
                <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    multiple
                    onChange={handleFallbackFiles}
                    className="hidden"
                />

                {/* Controles sobre el visor */}
                <div className="absolute bottom-3 inset-x-0 px-4 flex items-center justify-between pointer-events-none">
                    <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={isCommitting}
                        className="pointer-events-auto flex items-center gap-1.5 px-3 py-2 rounded-xl bg-black/60 backdrop-blur text-white text-xs font-semibold border border-white/20"
                    >
                        <ImagePlus size={16} /> Galería
                    </button>

                    <button
                        type="button"
                        onClick={handleCaptureFrame}
                        disabled={!cameraReady || isCommitting}
                        className="pointer-events-auto w-16 h-16 rounded-full bg-white border-4 border-slate-300 active:scale-90 transition-transform shadow-xl flex items-center justify-center disabled:opacity-40"
                        aria-label="Tomar foto"
                    >
                        <Camera size={26} className="text-slate-900" />
                    </button>

                    <div className="w-20 text-right text-[11px] font-semibold text-white/80 drop-shadow">
                        {cameraReady ? 'En vivo' : '...'}
                    </div>
                </div>
            </div>

            {/* Lista en vivo debajo de la cámara */}
            <div className="flex-1 overflow-y-auto bg-slate-900 px-3 py-3 space-y-3">
                {captures.length === 0 ? (
                    <div className="text-center py-8 text-slate-400 text-sm">
                        Toca el botón blanco para capturar fotos consecutivamente sin cerrar la cámara.
                    </div>
                ) : (
                    captures.map((cap, idx) => {
                        const isComplete = cap.detections.some(
                            (d) => d.categoryId && d.name && d.itemStatus
                        );

                        return (
                            <div
                                key={cap.captureId}
                                className={`rounded-xl border p-3 bg-slate-800/90 space-y-3 ${
                                    isComplete ? 'border-emerald-500/50' : 'border-slate-700'
                                }`}
                            >
                                {/* Cabecera de captura */}
                                <div className="flex items-start gap-3">
                                    <button
                                        type="button"
                                        onClick={() => setPreviewCapture(cap)}
                                        className="w-16 h-16 rounded-lg overflow-hidden bg-slate-950 shrink-0 border border-slate-700"
                                    >
                                        <img
                                            src={cap.dataUrl}
                                            alt={`Captura ${idx + 1}`}
                                            className="w-full h-full object-cover"
                                        />
                                    </button>

                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center justify-between">
                                            <span className="text-xs font-bold text-slate-200">
                                                Foto #{idx + 1}
                                            </span>
                                            <div className="flex items-center gap-2">
                                                <span
                                                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                                        isComplete
                                                            ? 'bg-emerald-500/20 text-emerald-300'
                                                            : 'bg-amber-500/20 text-amber-300'
                                                    }`}
                                                >
                                                    {isComplete ? 'Lista' : 'Por clasificar'}
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => handleDeleteCapture(cap.captureId)}
                                                    disabled={isCommitting}
                                                    className="p-1 text-slate-400 hover:text-red-400"
                                                    title="Eliminar foto"
                                                >
                                                    <Trash2 size={16} />
                                                </button>
                                            </div>
                                        </div>
                                        <p className="text-[11px] text-slate-400 mt-0.5">
                                            {new Date(cap.createdAt).toLocaleTimeString('es-MX', {
                                                hour: '2-digit',
                                                minute: '2-digit',
                                                second: '2-digit'
                                            })}
                                        </p>
                                    </div>
                                </div>

                                {/* Elementos detectados / asignados en esta foto */}
                                <div className="space-y-2.5">
                                    {cap.detections.map((det, dIdx) => {
                                        const catalogOptions = det.categoryId
                                            ? CATALOG_ITEMS[det.categoryId] || []
                                            : [];
                                        const selectedCatalogObj = catalogOptions.find(
                                            (c) => c.name === det.name
                                        );

                                        return (
                                            <div
                                                key={det.id}
                                                className="p-2.5 rounded-lg bg-slate-900/80 border border-slate-700/80 space-y-2"
                                            >
                                                {cap.detections.length > 1 && (
                                                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                                                        <span className="font-semibold">
                                                            Elemento {dIdx + 1} en esta foto
                                                        </span>
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                handleRemoveDetection(cap.captureId, det.id)
                                                            }
                                                            className="text-red-400 hover:underline"
                                                        >
                                                            Quitar
                                                        </button>
                                                    </div>
                                                )}

                                                {/* Categoría en 1 toque */}
                                                <div className="grid grid-cols-2 gap-1.5">
                                                    {DEFAULT_CATEGORIES.map((cat) => (
                                                        <button
                                                            key={cat.id}
                                                            type="button"
                                                            onClick={() =>
                                                                handleDetectionChange(cap.captureId, det.id, {
                                                                    categoryId: cat.id,
                                                                    name: '',
                                                                    type: null
                                                                })
                                                            }
                                                            className={`py-1.5 px-2 rounded-lg text-xs font-semibold border transition-colors ${
                                                                det.categoryId === cat.id
                                                                    ? 'bg-blue-600 border-blue-500 text-white'
                                                                    : 'bg-slate-800 border-slate-700 text-slate-300'
                                                            }`}
                                                        >
                                                            {cat.name}
                                                        </button>
                                                    ))}
                                                </div>

                                                {/* Selector de elemento del catálogo */}
                                                {det.categoryId && (
                                                    <select
                                                        value={det.name}
                                                        onChange={(e) =>
                                                            handleDetectionChange(cap.captureId, det.id, {
                                                                name: e.target.value,
                                                                type: null
                                                            })
                                                        }
                                                        className="w-full bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                                                    >
                                                        <option value="">Selecciona del catálogo...</option>
                                                        {catalogOptions.map((opt) => (
                                                            <option key={opt.name} value={opt.name}>
                                                                {opt.name}
                                                            </option>
                                                        ))}
                                                    </select>
                                                )}

                                                {/* Subtipo de extintor (sin inventar si no es legible) */}
                                                {selectedCatalogObj?.requiresType && (
                                                    <div className="flex flex-wrap gap-1.5 items-center">
                                                        <span className="text-[11px] text-slate-400 mr-1">
                                                            Tipo:
                                                        </span>
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                handleDetectionChange(cap.captureId, det.id, {
                                                                    type: null
                                                                })
                                                            }
                                                            className={`px-2 py-1 rounded text-[11px] font-semibold border ${
                                                                !det.type
                                                                    ? 'bg-slate-600 border-slate-400 text-white'
                                                                    : 'bg-slate-800 border-slate-700 text-slate-400'
                                                            }`}
                                                        >
                                                            Sin especificar
                                                        </button>
                                                        {selectedCatalogObj.options.map((opt) => (
                                                            <button
                                                                key={opt}
                                                                type="button"
                                                                onClick={() =>
                                                                    handleDetectionChange(cap.captureId, det.id, {
                                                                        type: opt
                                                                    })
                                                                }
                                                                className={`px-2.5 py-1 rounded text-[11px] font-bold border ${
                                                                    det.type === opt
                                                                        ? 'bg-indigo-600 border-indigo-400 text-white'
                                                                        : 'bg-slate-800 border-slate-700 text-slate-300'
                                                                }`}
                                                            >
                                                                {opt}
                                                            </button>
                                                        ))}
                                                    </div>
                                                )}

                                                {/* Estado (explícito, no asumido) */}
                                                <div className="grid grid-cols-3 gap-1.5">
                                                    {[
                                                        { id: ITEM_STATUSES.GOOD, active: 'bg-emerald-600 border-emerald-400 text-white' },
                                                        { id: ITEM_STATUSES.REGULAR, active: 'bg-amber-600 border-amber-400 text-white' },
                                                        { id: ITEM_STATUSES.BAD, active: 'bg-rose-600 border-rose-400 text-white' }
                                                    ].map((st) => (
                                                        <button
                                                            key={st.id}
                                                            type="button"
                                                            onClick={() =>
                                                                handleDetectionChange(cap.captureId, det.id, {
                                                                    itemStatus: st.id
                                                                })
                                                            }
                                                            className={`py-1.5 rounded-lg text-[11px] font-semibold border transition-colors ${
                                                                det.itemStatus === st.id
                                                                    ? st.active
                                                                    : 'bg-slate-800 border-slate-700 text-slate-300'
                                                            }`}
                                                        >
                                                            {STATUS_LABELS[st.id].label}
                                                        </button>
                                                    ))}
                                                </div>

                                                {/* Misma unidad + Observación manual */}
                                                <div className="flex flex-col gap-1.5 pt-1">
                                                    <label className="inline-flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                                                        <input
                                                            type="checkbox"
                                                            checked={!!det.sameUnitAsPrevious}
                                                            onChange={(e) =>
                                                                handleDetectionChange(cap.captureId, det.id, {
                                                                    sameUnitAsPrevious: e.target.checked
                                                                })
                                                            }
                                                            className="rounded border-slate-600 bg-slate-800 text-blue-600"
                                                        />
                                                        Foto adicional del mismo equipo (no sumar cantidad)
                                                    </label>

                                                    <input
                                                        type="text"
                                                        value={det.notes || ''}
                                                        onChange={(e) =>
                                                            handleDetectionChange(cap.captureId, det.id, {
                                                                notes: e.target.value
                                                            })
                                                        }
                                                        placeholder="Observación manual (opcional)..."
                                                        className="w-full bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                                                    />
                                                </div>
                                            </div>
                                        );
                                    })}

                                    <button
                                        type="button"
                                        onClick={() => handleAddDetection(cap.captureId)}
                                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-400 hover:text-blue-300"
                                    >
                                        <Layers size={13} /> + Otro elemento en esta foto
                                    </button>
                                </div>
                            </div>
                        );
                    })
                )}
            </div>

            {/* Footer de confirmación */}
            <footer className="px-4 py-3 bg-slate-950 border-t border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <button
                    type="button"
                    onClick={onClose}
                    disabled={isCommitting}
                    className="px-4 py-2.5 rounded-xl bg-slate-800 text-slate-200 text-xs font-semibold hover:bg-slate-700 disabled:opacity-50"
                >
                    Cerrar
                </button>
                <button
                    type="button"
                    onClick={handleConfirmAll}
                    disabled={isCommitting || readyCount === 0}
                    className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-40 transition-colors"
                >
                    {isCommitting ? (
                        <>
                            <Loader2 size={18} className="animate-spin" />
                            Guardando ({commitProgress.done}/{commitProgress.total})...
                        </>
                    ) : (
                        <>
                            <Check size={18} />
                            Confirmar e Incorporar ({readyCount})
                        </>
                    )}
                </button>
            </footer>

            {/* Modal simple de zoom para revisar foto */}
            {previewCapture && (
                <div
                    className="fixed inset-0 z-60 bg-black/90 flex items-center justify-center p-4"
                    onClick={() => setPreviewCapture(null)}
                >
                    <img
                        src={previewCapture.dataUrl}
                        alt="Vista previa"
                        className="max-w-full max-h-full rounded-xl object-contain"
                    />
                </div>
            )}
        </div>
    );
}
