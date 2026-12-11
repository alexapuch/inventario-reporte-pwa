import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
    X, Camera, Trash2, Check, AlertCircle, ImagePlus, Loader2,
    Layers, WifiOff, RotateCcw, ChevronDown, ChevronUp, MessageSquarePlus, Zap, CheckSquare, Square, RefreshCw
} from 'lucide-react';
import { DEFAULT_CATEGORIES, CATALOG_ITEMS, ITEM_STATUSES, STATUS_LABELS, SPECIAL_ZONE_CHANGE } from '../../data/constants';
import {
    blobToDataUrl,
    saveCameraCapture,
    getCameraCaptures,
    removeCameraCapture,
    removeCameraCaptures
} from '../../lib/cameraQueueStorage';
import {
    commitCameraCaptures,
    mergeUploadedResultsIntoChecklists,
    preUploadCapture,
    discardPreUploadedUrl
} from '../../lib/cameraBatchCommit';
import {
    formatClassificationLabel,
    isCaptureComplete,
    getQuickFrequentItems
} from '../../lib/cameraCatalogHelpers';

const createEmptyDetection = (isObservation = false) => ({
    id: crypto.randomUUID(),
    isObservation,
    categoryId: isObservation ? 'signage' : '',
    name: '',
    customTitle: '',
    type: null,
    itemStatus: isObservation ? ITEM_STATUSES.BAD : ITEM_STATUSES.GOOD,
    notes: '',
    sameUnitAsPrevious: false
});

export function ContinuousCameraModal({ isOpen, onClose, company, zoneName, onUpdateCompany, onMergeChecklists }) {
    const isObservationZone =
        zoneName === SPECIAL_ZONE_CHANGE ||
        (zoneName || '').toUpperCase().includes('OBSERVACION');
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const thumbCanvasRef = useRef(null);
    const streamRef = useRef(null);
    const fileInputRef = useRef(null);
    const captureSeqRef = useRef(0);

    const [cameraError, setCameraError] = useState('');
    const [cameraReady, setCameraReady] = useState(false);
    const [captureFeedback, setCaptureFeedback] = useState(false);

    const [captures, setCaptures] = useState([]);
    const capturesRef = useRef([]);
    const [previewCapture, setPreviewCapture] = useState(null);
    const [commitFeedback, setCommitFeedback] = useState(null); // { type: 'success' | 'error', message: string }

    useEffect(() => {
        capturesRef.current = captures;
    }, [captures]);

    // Tarjetas expandidas manualmente (las pendientes siempre se muestran expandidas)
    const [expandedIds, setExpandedIds] = useState(() => new Set());
    // Desplegable de observación por detección
    const [openNotesIds, setOpenNotesIds] = useState(() => new Set());

    // Última clasificación persistida entre zonas (para acceso en 1 toque)
    const [lastClassification, setLastClassification] = useState(() => {
        try {
            const raw = localStorage.getItem('smart_camera_last_classification');
            return raw ? JSON.parse(raw) : null;
        } catch {
            return null;
        }
    });
    const [recentItems, setRecentItems] = useState([]);

    // Incremento 2: Modo Captura Rápida (fijar elemento para múltiples fotos seguidas)
    const [lockedPreset, setLockedPreset] = useState(null); // { categoryId, name, type }
    const [lockedSameUnit, setLockedSameUnit] = useState(false);
    const [isLockPickerOpen, setIsLockPickerOpen] = useState(false);
    const [lockPickerCat, setLockPickerCat] = useState('equipment');

    // Incremento 3: Modo Selección Múltiple (clasificación masiva)
    const [isSelectionMode, setIsSelectionMode] = useState(false);
    const [selectedIds, setSelectedIds] = useState(() => new Set());
    const [bulkCat, setBulkCat] = useState('signage');
    const [bulkCatalogOpen, setBulkCatalogOpen] = useState(false);
    const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);

    const [isCommitting, setIsCommitting] = useState(false);
    const [commitProgress, setCommitProgress] = useState({ done: 0, total: 0 });
    const [offerOfflineSave, setOfferOfflineSave] = useState(false);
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

    const sortNewestFirst = useCallback((list) => {
        return [...list].sort((a, b) => {
            if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
            return (b.seq || 0) - (a.seq || 0);
        });
    }, []);

    // Cargar capturas pendientes de IndexedDB al abrir
    useEffect(() => {
        if (!isOpen || !company?.id || !zoneName) return;
        let mounted = true;
        getCameraCaptures(company.id, zoneName)
            .then((saved) => {
                if (!mounted) return;
                const maxSeq = saved.reduce((max, item) => Math.max(max, item.seq || 0), 0);
                captureSeqRef.current = maxSeq;
                setCaptures(sortNewestFirst(saved));
            })
            .catch((err) => console.error('[ContinuousCameraModal] Error cargando IDB:', err));
        return () => {
            mounted = false;
        };
    }, [isOpen, company?.id, zoneName, sortNewestFirst]);

    // Iniciar / detener cámara trasera (compatible iOS Safari con auto-recuperación)
    const stopStream = useCallback(() => {
        if (streamRef.current) {
            streamRef.current.getTracks().forEach((t) => {
                t.onended = null;
                t.stop();
            });
            streamRef.current = null;
        }
        if (videoRef.current) {
            videoRef.current.srcObject = null;
        }
        setCameraReady(false);
    }, []);

    const startCamera = useCallback(async () => {
        stopStream();
        setCameraError('');

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            setCameraError('Tu navegador no soporta cámara integrada. Usa el botón "Galería".');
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

            streamRef.current = stream;

            // Detectar si iOS Safari termina la pista de video inesperadamente
            const videoTrack = stream.getVideoTracks()[0];
            if (videoTrack) {
                videoTrack.onended = () => {
                    setCameraReady(false);
                };
            }

            if (videoRef.current) {
                videoRef.current.srcObject = stream;
                await videoRef.current.play().catch(() => {});
            }
            setCameraReady(true);
        } catch (err) {
            console.warn('[ContinuousCameraModal] getUserMedia error:', err);
            setCameraError(
                'No se pudo abrir la cámara en vivo. Verifica permisos en Safari o usa "Galería".'
            );
        }
    }, [stopStream]);

    useEffect(() => {
        if (!isOpen) {
            stopStream();
            return;
        }

        startCamera();

        // Reanudar cámara automáticamente si el usuario vuelve a Safari o tras un diálogo
        const handleVisibility = () => {
            if (document.visibilityState === 'visible' && isOpen) {
                const track = streamRef.current?.getVideoTracks?.()[0];
                if (!track || track.readyState !== 'live' || videoRef.current?.paused) {
                    startCamera();
                }
            }
        };
        document.addEventListener('visibilitychange', handleVisibility);

        return () => {
            document.removeEventListener('visibilitychange', handleVisibility);
            stopStream();
        };
    }, [isOpen, startCamera, stopStream]);

    // Elementos frecuentes/recientes calculados de la zona actual + sesión
    const quickFrequentItems = useMemo(
        () =>
            getQuickFrequentItems({
                checklists: company?.checklists || [],
                zoneName,
                recentItems,
                limit: 6
            }),
        [company?.checklists, zoneName, recentItems]
    );

    const recordClassificationUsage = useCallback((categoryId, name, type = null) => {
        if (!categoryId || !name) return;
        const entry = { categoryId, name, type: type || null };
        setLastClassification(entry);
        try {
            localStorage.setItem('smart_camera_last_classification', JSON.stringify(entry));
        } catch {}
        setRecentItems((prev) => {
            const filtered = prev.filter(
                (i) => !(i.categoryId === entry.categoryId && i.name === entry.name && i.type === entry.type)
            );
            return [entry, ...filtered].slice(0, 6);
        });
    }, []);

    const recordAndPreUpload = useCallback(async (record) => {
        await saveCameraCapture(record);
        const nextList = sortNewestFirst([...capturesRef.current, record]);
        capturesRef.current = nextList;
        setCaptures(nextList);

        // Pre-subir en segundo plano mientras el usuario sigue tomando/clasificando fotos
        if (navigator.onLine) {
            preUploadCapture(record)
                .then((url) => {
                    if (!url) return;
                    const exists = capturesRef.current.some((c) => c.captureId === record.captureId);
                    if (!exists) {
                        discardPreUploadedUrl(url);
                        return;
                    }
                    const updated = capturesRef.current.map((c) =>
                        c.captureId === record.captureId ? { ...c, uploadedUrl: url } : c
                    );
                    capturesRef.current = updated;
                    setCaptures(updated);
                })
                .catch(() => {
                    // Si falla en segundo plano, se reintentará automáticamente al confirmar
                });
        }
    }, [sortNewestFirst]);

    // Captura continua instantánea sin bloquear nuevos disparos
    const handleCaptureFrame = () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas || !cameraReady) return;

        const rawW = video.videoWidth || 1280;
        const rawH = video.videoHeight || 720;
        const maxSide = 1600;
        let w = rawW;
        let h = rawH;
        if (w > maxSide || h > maxSide) {
            if (w > h) {
                h = Math.round((h * maxSide) / w);
                w = maxSide;
            } else {
                w = Math.round((w * maxSide) / h);
                h = maxSide;
            }
        }
        canvas.width = w;
        canvas.height = h;

        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, w, h);

        // Asignar timestamp y secuencia de forma síncrona al disparar para evitar desorden entre capturas rápidas
        const capturedAt = Date.now();
        const captureSeq = ++captureSeqRef.current;
        const captureId = crypto.randomUUID();

        // Feedback visual discreto e inmediato
        setCaptureFeedback(true);
        setTimeout(() => setCaptureFeedback(false), 450);
        if (navigator.vibrate) {
            try { navigator.vibrate(20); } catch {}
        }

        // Generar miniatura ligera (240px) para no saturar la memoria gráfica de iOS Safari
        let thumbDataUrl = null;
        const thumbCanvas = thumbCanvasRef.current;
        if (thumbCanvas) {
            const thumbMax = 240;
            const ratio = Math.min(thumbMax / w, thumbMax / h, 1);
            thumbCanvas.width = Math.max(1, Math.round(w * ratio));
            thumbCanvas.height = Math.max(1, Math.round(h * ratio));
            const tCtx = thumbCanvas.getContext('2d');
            tCtx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
            thumbDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.65);
        }

        canvas.toBlob(
            async (blob) => {
                if (!blob) return;
                const dataUrl = await blobToDataUrl(blob);
                const initialDetection = isObservationZone
                    ? createEmptyDetection(true)
                    : lockedPreset
                        ? {
                              ...createEmptyDetection(false),
                              categoryId: lockedPreset.categoryId,
                              name: lockedPreset.name,
                              type: lockedPreset.type || null,
                              itemStatus: ITEM_STATUSES.GOOD,
                              sameUnitAsPrevious: lockedSameUnit
                          }
                        : createEmptyDetection(false);
                const record = {
                    captureId,
                    companyId: company.id,
                    zoneName,
                    createdAt: capturedAt,
                    seq: captureSeq,
                    precompressed: true,
                    thumbDataUrl,
                    dataUrl,
                    status: 'pending_review',
                    uploadedUrl: null,
                    detections: [initialDetection]
                };
                await recordAndPreUpload(record);
            },
            'image/jpeg',
            0.75
        );
    };

    // Fallback: agregar fotos desde archivo/galería/cámara nativa
    const handleFallbackFiles = async (e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        if (files.length === 0) return;

        for (const file of files) {
            const capturedAt = Date.now();
            const captureSeq = ++captureSeqRef.current;
            const dataUrl = await blobToDataUrl(file);
            const initialDetection = isObservationZone
                ? createEmptyDetection(true)
                : lockedPreset
                    ? {
                          ...createEmptyDetection(false),
                          categoryId: lockedPreset.categoryId,
                          name: lockedPreset.name,
                          type: lockedPreset.type || null,
                          itemStatus: ITEM_STATUSES.GOOD,
                          sameUnitAsPrevious: lockedSameUnit
                      }
                    : createEmptyDetection(false);
            const record = {
                captureId: crypto.randomUUID(),
                companyId: company.id,
                zoneName,
                createdAt: capturedAt,
                seq: captureSeq,
                dataUrl,
                status: 'pending_review',
                uploadedUrl: null,
                detections: [initialDetection]
            };
            await recordAndPreUpload(record);
        }
    };

    const updateCaptureRecord = async (captureId, updater) => {
        const current = capturesRef.current;
        const target = current.find((c) => c.captureId === captureId);
        if (!target) return;
        const updatedRecord = updater(target);
        const nextList = current.map((c) => (c.captureId === captureId ? updatedRecord : c));
        capturesRef.current = nextList;
        setCaptures(nextList);
        await saveCameraCapture(updatedRecord);
    };

    const handleDetectionChange = async (captureId, detId, patch, trackUsage = false) => {
        await updateCaptureRecord(captureId, (c) => ({
            ...c,
            detections: c.detections.map((d) => {
                if (d.id !== detId) return d;
                const next = { ...d, ...patch };
                if (trackUsage && next.categoryId && next.name) {
                    recordClassificationUsage(next.categoryId, next.name, next.type || null);
                }
                return next;
            })
        }));
    };

    // Aplicar clasificación rápida en 1 toque (asigna Bueno por defecto para agilizar, modificable al expandir)
    const handleQuickAssign = async (captureId, detId, preset) => {
        await handleDetectionChange(
            captureId,
            detId,
            {
                categoryId: preset.categoryId,
                name: preset.name,
                type: preset.type || null,
                itemStatus: ITEM_STATUSES.GOOD
            },
            true
        );
    };

    const handleAddDetection = async (captureId) => {
        await updateCaptureRecord(captureId, (c) => ({
            ...c,
            detections: [...c.detections, createEmptyDetection()]
        }));
        setExpandedIds((prev) => new Set(prev).add(captureId));
    };

    const handleRemoveDetection = async (captureId, detId) => {
        await updateCaptureRecord(captureId, (c) => ({
            ...c,
            detections: c.detections.filter((d) => d.id !== detId)
        }));
    };

    const handleDeleteCapture = async (captureId) => {
        const target = capturesRef.current.find((c) => c.captureId === captureId);
        if (target?.uploadedUrl) {
            discardPreUploadedUrl(target.uploadedUrl);
        }
        await removeCameraCapture(captureId);
        const nextList = capturesRef.current.filter((c) => c.captureId !== captureId);
        capturesRef.current = nextList;
        setCaptures(nextList);
        setExpandedIds((prev) => {
            const next = new Set(prev);
            next.delete(captureId);
            return next;
        });
    };

    const toggleExpandCard = (captureId) => {
        setExpandedIds((prev) => {
            const next = new Set(prev);
            if (next.has(captureId)) {
                next.delete(captureId);
            } else {
                next.add(captureId);
            }
            return next;
        });
    };

    const toggleNotesInput = (detId) => {
        setOpenNotesIds((prev) => {
            const next = new Set(prev);
            if (next.has(detId)) next.delete(detId);
            else next.add(detId);
            return next;
        });
    };

    // Incremento 3: Acciones de selección múltiple (sin afectar fotos no seleccionadas)
    const toggleSelectCapture = (captureId) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(captureId)) next.delete(captureId);
            else next.add(captureId);
            return next;
        });
    };

    const handleBulkAssignClassification = async (preset) => {
        if (selectedIds.size === 0) return;
        const idsToUpdate = new Set(selectedIds);
        const updatedRecords = [];

        const nextList = capturesRef.current.map((c) => {
            if (!idsToUpdate.has(c.captureId)) return c;
            const firstDet = c.detections[0] || createEmptyDetection();
            const updatedDet = {
                ...firstDet,
                categoryId: preset.categoryId,
                name: preset.name,
                type: preset.type || null,
                itemStatus: firstDet.itemStatus || ITEM_STATUSES.GOOD
            };
            const nextCap = {
                ...c,
                detections: [updatedDet, ...c.detections.slice(1)]
            };
            updatedRecords.push(nextCap);
            return nextCap;
        });

        capturesRef.current = nextList;
        setCaptures(nextList);
        recordClassificationUsage(preset.categoryId, preset.name, preset.type || null);
        await Promise.all(updatedRecords.map((rec) => saveCameraCapture(rec)));
        setBulkCatalogOpen(false);
    };

    const handleBulkAssignStatus = async (newStatus) => {
        if (selectedIds.size === 0) return;
        const idsToUpdate = new Set(selectedIds);
        const updatedRecords = [];

        const nextList = capturesRef.current.map((c) => {
            if (!idsToUpdate.has(c.captureId)) return c;
            const nextCap = {
                ...c,
                detections: c.detections.map((d) => ({ ...d, itemStatus: newStatus }))
            };
            updatedRecords.push(nextCap);
            return nextCap;
        });

        capturesRef.current = nextList;
        setCaptures(nextList);
        await Promise.all(updatedRecords.map((rec) => saveCameraCapture(rec)));
    };

    const handleBulkDeleteSelected = async () => {
        if (selectedIds.size === 0) return;
        if (!confirmBulkDelete) {
            setConfirmBulkDelete(true);
            setTimeout(() => setConfirmBulkDelete(false), 3500);
            return;
        }
        const idsToDelete = Array.from(selectedIds);
        capturesRef.current.forEach((c) => {
            if (selectedIds.has(c.captureId) && c.uploadedUrl) {
                discardPreUploadedUrl(c.uploadedUrl);
            }
        });
        await removeCameraCaptures(idsToDelete);
        const nextList = capturesRef.current.filter((c) => !selectedIds.has(c.captureId));
        capturesRef.current = nextList;
        setCaptures(nextList);
        setSelectedIds(new Set());
        setConfirmBulkDelete(false);
        setIsSelectionMode(false);
    };

    // Priorizar pendientes arriba (última tomada primero) y completadas (contraídas) abajo
    const { pendingCaptures, completedCaptures } = useMemo(() => {
        // Calcular número cronológico real (1 = primera foto tomada)
        const chronological = [...captures].sort((a, b) => {
            if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
            return (a.seq || 0) - (b.seq || 0);
        });
        const numberById = new Map();
        chronological.forEach((c, idx) => numberById.set(c.captureId, idx + 1));

        const ordered = sortNewestFirst(captures);
        const pending = [];
        const completed = [];
        ordered.forEach((cap) => {
            const entry = { cap, displayNumber: numberById.get(cap.captureId) || 1 };
            const complete = isCaptureComplete(cap);
            // Mantener en la lista superior cualquier tarjeta pendiente o actualmente expandida/enfocada
            // para evitar que React desmonte el textarea y cierre el teclado al escribir.
            if (!complete || expandedIds.has(cap.captureId)) {
                pending.push(entry);
            } else {
                completed.push(entry);
            }
        });
        return { pendingCaptures: pending, completedCaptures: completed };
    }, [captures, sortNewestFirst, expandedIds]);

    const readyCount = useMemo(
        () => captures.filter((c) => isCaptureComplete(c)).length,
        [captures]
    );
    const incompleteCount = captures.length - readyCount;

    const handleConfirmAll = async (forceOffline = false) => {
        const readyList = captures.filter((c) => isCaptureComplete(c));
        if (readyList.length === 0) {
            setCommitFeedback({
                type: 'error',
                message: 'No hay fotos clasificadas listas para guardar.'
            });
            return;
        }

        const useOfflineMode = forceOffline || !navigator.onLine;
        setCommitFeedback(null);
        setOfferOfflineSave(false);
        setIsCommitting(true);
        setCommitProgress({ done: 0, total: readyList.length });

        try {
            const { updatedChecklists, uploadedResults, committedCaptureIds } = await commitCameraCaptures({
                captures: readyList,
                existingChecklists: company.checklists || [],
                zoneName,
                onProgress: (done, total) => setCommitProgress({ done, total }),
                forceOffline: useOfflineMode
            });

            if (committedCaptureIds.length === 0) {
                throw new Error('No se pudo confirmar el guardado de las fotografías.');
            }

            if (onMergeChecklists && !useOfflineMode) {
                await Promise.race([
                    onMergeChecklists(company.id, (latestChecklists) =>
                        mergeUploadedResultsIntoChecklists(latestChecklists, uploadedResults, zoneName)
                    ),
                    new Promise((_, reject) =>
                        setTimeout(() => reject(new Error('Sin respuesta de red al guardar en Firestore.')), 15000)
                    )
                ]);
            } else {
                // Con persistencia offline de Firestore, updateDoc se encola localmente sin bloquear la UI
                await Promise.race([
                    onUpdateCompany({
                        ...company,
                        checklists: updatedChecklists
                    }),
                    new Promise((resolve) => setTimeout(resolve, 1500))
                ]);
            }

            await removeCameraCaptures(committedCaptureIds);
            const remaining = capturesRef.current.filter((c) => !committedCaptureIds.includes(c.captureId));
            capturesRef.current = remaining;
            setCaptures(remaining);

            setCommitFeedback({
                type: 'success',
                message: useOfflineMode
                    ? `✓ ${committedCaptureIds.length} foto(s) guardadas OFFLINE. Al salir con señal toca "Sincronizar".`
                    : remaining.length === 0
                        ? `✓ ${committedCaptureIds.length} foto(s) guardadas en el inventario.`
                        : `✓ ${committedCaptureIds.length} foto(s) guardadas. Quedan ${remaining.length} pendientes por clasificar.`
            });

            if (remaining.length === 0) {
                setTimeout(() => {
                    setCommitFeedback(null);
                    onClose();
                }, useOfflineMode ? 1400 : 650);
            }
        } catch (err) {
            console.error('[ContinuousCameraModal] Error al incorporar capturas:', err);
            setOfferOfflineSave(true);
            setCommitFeedback({
                type: 'error',
                message: `Sin señal estable (${err.message}). Tus fotos siguen seguras; puedes reintentar o tocar "Guardar Offline".`
            });
        } finally {
            setIsCommitting(false);
        }
    };

    if (!isOpen) return null;

    const renderCaptureCard = ({ cap, displayNumber }) => {
        const complete = isCaptureComplete(cap);
        const isSelected = selectedIds.has(cap.captureId);
        const isExpanded = !isSelectionMode && (!complete || expandedIds.has(cap.captureId));

        // Tarjeta contraída (o en modo selección múltiple)
        if (!isExpanded) {
            const firstDet = cap.detections[0];
            const extraCount = cap.detections.length - 1;
            const statusObj = STATUS_LABELS[firstDet?.itemStatus];

            return (
                <div
                    key={cap.captureId}
                    onClick={() =>
                        isSelectionMode
                            ? toggleSelectCapture(cap.captureId)
                            : toggleExpandCard(cap.captureId)
                    }
                    className={`flex items-center gap-3 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                        isSelectionMode && isSelected
                            ? 'border-blue-500 bg-blue-950/40'
                            : complete
                                ? 'border-emerald-500/40 bg-slate-800/70 active:bg-slate-800'
                                : 'border-amber-500/40 bg-slate-800/90 active:bg-slate-800'
                    }`}
                >
                    {isSelectionMode && (
                        <div className="shrink-0 text-blue-400">
                            {isSelected ? <CheckSquare size={20} /> : <Square size={20} className="text-slate-500" />}
                        </div>
                    )}

                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            setPreviewCapture(cap);
                        }}
                        className="w-11 h-11 rounded-lg overflow-hidden bg-slate-950 shrink-0 border border-slate-700"
                    >
                        <img
                            src={cap.thumbDataUrl || cap.dataUrl}
                            alt={`Foto ${displayNumber}`}
                            className="w-full h-full object-cover"
                        />
                    </button>

                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-white truncate">
                                #{displayNumber} · {firstDet?.isObservation ? (firstDet.customTitle?.trim() || firstDet.notes || 'Observación') : (firstDet?.name ? formatClassificationLabel(firstDet) : 'Sin clasificar')}
                            </span>
                            {extraCount > 0 && (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 shrink-0">
                                    +{extraCount}
                                </span>
                            )}
                        </div>
                        <div className="flex items-center gap-2 mt-0.5">
                            <span
                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                    !complete
                                        ? 'bg-amber-500/20 text-amber-300'
                                        : firstDet?.itemStatus === ITEM_STATUSES.GOOD
                                            ? 'bg-emerald-500/20 text-emerald-300'
                                            : firstDet?.itemStatus === ITEM_STATUSES.REGULAR
                                                ? 'bg-amber-500/20 text-amber-300'
                                                : 'bg-rose-500/20 text-rose-300'
                                }`}
                            >
                                {complete ? (statusObj?.label || 'Listo') : 'Pendiente'}
                            </span>
                            {firstDet?.sameUnitAsPrevious && (
                                <span className="text-[10px] text-slate-400">Mismo equipo</span>
                            )}
                            {firstDet?.notes && (
                                <span className="text-[10px] text-slate-400 truncate max-w-[120px]">
                                    · {firstDet.notes}
                                </span>
                            )}
                        </div>
                    </div>

                    {!isSelectionMode && (
                        <div className="flex items-center gap-1 shrink-0">
                            <ChevronDown size={18} className="text-slate-400" />
                        </div>
                    )}
                </div>
            );
        }

        // Tarjeta expandida (pendiente o editando)
        return (
            <div
                key={cap.captureId}
                onFocusCapture={() => {
                    if (!expandedIds.has(cap.captureId)) {
                        setExpandedIds((prev) => new Set(prev).add(cap.captureId));
                    }
                }}
                className={`rounded-xl border p-3 bg-slate-800/95 space-y-2.5 ${
                    complete ? 'border-emerald-500/50' : 'border-amber-500/40'
                }`}
            >
                <div className="flex items-center gap-3">
                    <button
                        type="button"
                        onClick={() => setPreviewCapture(cap)}
                        className="w-14 h-14 rounded-lg overflow-hidden bg-slate-950 shrink-0 border border-slate-700"
                    >
                        <img
                            src={cap.thumbDataUrl || cap.dataUrl}
                            alt={`Captura ${displayNumber}`}
                            className="w-full h-full object-cover"
                        />
                    </button>

                    <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-100">
                                Foto #{displayNumber}
                            </span>
                            <div className="flex items-center gap-1.5">
                                <span
                                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                        complete
                                            ? 'bg-emerald-500/20 text-emerald-300'
                                            : 'bg-amber-500/20 text-amber-300'
                                    }`}
                                >
                                    {complete ? 'Clasificada' : 'Pendiente'}
                                </span>
                                {complete && (
                                    <button
                                        type="button"
                                        onClick={() => toggleExpandCard(cap.captureId)}
                                        className="p-1 text-slate-400 hover:text-white"
                                        title="Contraer"
                                    >
                                        <ChevronUp size={16} />
                                    </button>
                                )}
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
                        <p className="text-[11px] text-slate-400">
                            {new Date(cap.createdAt).toLocaleTimeString('es-MX', {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit'
                            })}
                        </p>
                    </div>
                </div>

                {/* Detecciones dentro de la foto */}
                <div className="space-y-2.5">
                    {cap.detections.map((det, dIdx) => {
                        const catalogOptions = det.categoryId
                            ? CATALOG_ITEMS[det.categoryId] || []
                            : [];
                        const selectedCatalogObj = catalogOptions.find((c) => c.name === det.name);
                        const notesVisible = openNotesIds.has(det.id) || Boolean(det.notes);

                        return (
                            <div
                                key={det.id}
                                className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-700/80 space-y-2"
                            >
                                {det.isObservation ? (
                                    <div className="space-y-2">
                                        <input
                                            type="text"
                                            value={det.customTitle || ''}
                                            onChange={(e) =>
                                                handleDetectionChange(cap.captureId, det.id, {
                                                    customTitle: e.target.value
                                                })
                                            }
                                            placeholder="Título personalizado (opcional, ej. Tablero sin tapa)..."
                                            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-2 text-[16px] sm:text-xs text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        />
                                        <textarea
                                            rows={2}
                                            value={det.notes || ''}
                                            onChange={(e) =>
                                                handleDetectionChange(cap.captureId, det.id, {
                                                    notes: e.target.value
                                                })
                                            }
                                            placeholder="Escribe la observación que aparecerá en el PDF..."
                                            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-2 text-[16px] sm:text-xs text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        />
                                        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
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
                                            Misma observación anterior (agrupar foto)
                                        </label>
                                    </div>
                                ) : (
                                <>
                                {cap.detections.length > 1 && (
                                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                                        <span className="font-semibold">
                                            Elemento {dIdx + 1} en esta foto
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => handleRemoveDetection(cap.captureId, det.id)}
                                            className="text-red-400 hover:underline"
                                        >
                                            Quitar
                                        </button>
                                    </div>
                                )}

                                {/* Acceso rápido: Repetir última clasificación (1 toque) */}
                                {lastClassification && !det.name && (
                                    <button
                                        type="button"
                                        onClick={() =>
                                            handleQuickAssign(cap.captureId, det.id, lastClassification)
                                        }
                                        className="w-full py-2 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 active:scale-[0.99] text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow"
                                    >
                                        <RotateCcw size={14} />
                                        Repetir: {formatClassificationLabel(lastClassification)}
                                    </button>
                                )}

                                {/* Chips de elementos frecuentes/recientes (sin pasar por categoría) */}
                                {!det.name && quickFrequentItems.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5">
                                        {quickFrequentItems.map((qItem) => (
                                            <button
                                                key={`${qItem.categoryId}-${qItem.name}-${qItem.type || ''}`}
                                                type="button"
                                                onClick={() =>
                                                    handleQuickAssign(cap.captureId, det.id, qItem)
                                                }
                                                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 active:bg-blue-600 border border-slate-700 text-[11px] font-semibold text-slate-200 transition-colors"
                                            >
                                                {qItem.label}
                                            </button>
                                        ))}
                                    </div>
                                )}

                                {/* Selector completo de Categoría */}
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
                                            handleDetectionChange(
                                                cap.captureId,
                                                det.id,
                                                { name: e.target.value, type: null },
                                                true
                                            )
                                        }
                                        className="w-full bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-2 text-[16px] sm:text-xs text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                                    >
                                        <option value="">Selecciona del catálogo...</option>
                                        {catalogOptions.map((opt) => (
                                            <option key={opt.name} value={opt.name}>
                                                {opt.name}
                                            </option>
                                        ))}
                                    </select>
                                )}

                                {/* Subtipo de extintor */}
                                {selectedCatalogObj?.requiresType && (
                                    <div className="flex flex-wrap gap-1.5 items-center">
                                        <span className="text-[11px] text-slate-400 mr-1">Tipo:</span>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                handleDetectionChange(
                                                    cap.captureId,
                                                    det.id,
                                                    { type: null },
                                                    true
                                                )
                                            }
                                            className={`px-2 py-1 rounded text-[11px] font-semibold border ${
                                                !det.type
                                                    ? 'bg-slate-600 border-slate-400 text-white'
                                                    : 'bg-slate-800 border-slate-700 text-slate-400'
                                            }`}
                                        >
                                            Sin esp.
                                        </button>
                                        {selectedCatalogObj.options.map((opt) => (
                                            <button
                                                key={opt}
                                                type="button"
                                                onClick={() =>
                                                    handleDetectionChange(
                                                        cap.captureId,
                                                        det.id,
                                                        { type: opt },
                                                        true
                                                    )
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

                                {/* Estado de conservación (1 toque) */}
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
                                            className={`py-2 rounded-lg text-xs font-semibold border transition-colors ${
                                                det.itemStatus === st.id
                                                    ? st.active
                                                    : 'bg-slate-800 border-slate-700 text-slate-300'
                                            }`}
                                        >
                                            {STATUS_LABELS[st.id].label}
                                        </button>
                                    ))}
                                </div>

                                {/* Controles secundarios compactos */}
                                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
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
                                        Mismo equipo (no sumar)
                                    </label>

                                    <div className="flex items-center gap-3">
                                        <button
                                            type="button"
                                            onClick={() => toggleNotesInput(det.id)}
                                            className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
                                        >
                                            <MessageSquarePlus size={13} /> Obs.
                                        </button>
                                        {dIdx === cap.detections.length - 1 && (
                                            <button
                                                type="button"
                                                onClick={() => handleAddDetection(cap.captureId)}
                                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-400 hover:text-blue-300"
                                            >
                                                <Layers size={13} /> + Elemento
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {notesVisible && (
                                    <input
                                        type="text"
                                        value={det.notes || ''}
                                        onChange={(e) =>
                                            handleDetectionChange(cap.captureId, det.id, {
                                                notes: e.target.value
                                            })
                                        }
                                        placeholder="Observación manual (opcional)..."
                                        className="w-full bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[16px] sm:text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                                    />
                                )}
                                </>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>
        );
    };

    return (
        <div className="fixed inset-0 z-50 bg-slate-950 text-white flex flex-col overflow-hidden">
            {/* Header con respeto de safe-area iOS */}
            <header
                className="flex items-center justify-between px-4 pb-2.5 bg-slate-900 border-b border-slate-800 shrink-0"
                style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top))' }}
            >
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-blue-400">
                            Cámara Continua
                        </span>
                        {!isOnline && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                                <WifiOff size={10} /> Offline
                            </span>
                        )}
                    </div>
                    <h3 className="text-sm font-bold truncate">{zoneName}</h3>
                </div>

                <div className="flex items-center gap-2">
                    {isOnline && captures.length > 0 && (
                        <span
                            className="px-2 py-1 rounded-full bg-emerald-900/50 border border-emerald-500/40 text-[10px] font-bold text-emerald-300"
                            title="Fotos ya pre-subidas a la nube"
                        >
                            ☁️ {captures.filter((c) => c.uploadedUrl).length}/{captures.length}
                        </span>
                    )}
                    <span className="px-2.5 py-1 rounded-full bg-slate-800 text-xs font-bold text-slate-200">
                        {incompleteCount > 0
                            ? `${incompleteCount} pend. · ${readyCount} listas`
                            : `${captures.length} ${captures.length === 1 ? 'foto' : 'fotos'}`}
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

            {/* Visor de cámara */}
            <div className="relative bg-black shrink-0 h-[34vh] min-h-[210px] max-h-[320px] flex items-center justify-center overflow-hidden">
                {cameraError ? (
                    <div className="p-5 text-center max-w-sm space-y-2.5">
                        <AlertCircle className="mx-auto text-amber-400" size={28} />
                        <p className="text-xs text-slate-300">{cameraError}</p>
                        <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
                        >
                            <ImagePlus size={18} /> Usar Galería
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
                        {captureFeedback && (
                            <div className="absolute top-2.5 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-emerald-600/90 text-white text-[11px] font-bold shadow pointer-events-none">
                                ✓ Foto capturada
                            </div>
                        )}
                    </>
                )}

                <canvas ref={canvasRef} className="hidden" />
                <canvas ref={thumbCanvasRef} className="hidden" />
                <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    multiple
                    onChange={handleFallbackFiles}
                    className="hidden"
                />

                {/* Controles accesibles con el pulgar */}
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

                    <button
                        type="button"
                        onClick={startCamera}
                        disabled={isCommitting}
                        className="pointer-events-auto flex items-center gap-1 px-2.5 py-2 rounded-xl bg-black/60 backdrop-blur text-white text-[11px] font-semibold border border-white/20"
                        title="Reiniciar cámara si se congela"
                    >
                        <RefreshCw size={14} /> Reiniciar
                    </button>
                </div>
            </div>

            {/* Barra compacta de Modo Captura Rápida (oculta en zona de Observaciones / Cambios) */}
            {!isObservationZone && (
            <div className="bg-slate-950 border-b border-slate-800 px-3 py-2 shrink-0">
                <div className="flex items-center justify-between gap-2">
                    {lockedPreset ? (
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-xs font-bold truncate">
                                <Zap size={13} className="shrink-0" />
                                <span className="truncate">Fijado: {formatClassificationLabel(lockedPreset)}</span>
                            </span>
                            <label className="inline-flex items-center gap-1 text-[11px] text-slate-300 shrink-0 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={lockedSameUnit}
                                    onChange={(e) => setLockedSameUnit(e.target.checked)}
                                    className="rounded border-slate-600 bg-slate-800 text-indigo-500"
                                />
                                Mismo eq.
                            </label>
                        </div>
                    ) : (
                        <button
                            type="button"
                            onClick={() => setIsLockPickerOpen((v) => !v)}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-white"
                        >
                            <Zap size={14} className="text-indigo-400" />
                            Captura rápida: <span className="text-indigo-400 underline">Fijar elemento</span>
                        </button>
                    )}

                    <div className="flex items-center gap-1.5 shrink-0">
                        {lockedPreset && (
                            <>
                                <button
                                    type="button"
                                    onClick={() => setIsLockPickerOpen((v) => !v)}
                                    className="px-2 py-1 rounded-md bg-slate-800 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
                                >
                                    Cambiar
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setLockedPreset(null);
                                        setLockedSameUnit(false);
                                        setIsLockPickerOpen(false);
                                    }}
                                    className="p-1 rounded-md bg-slate-800 text-slate-400 hover:text-white"
                                    title="Desactivar captura rápida"
                                >
                                    <X size={14} />
                                </button>
                            </>
                        )}
                    </div>
                </div>

                {/* Selector desplegable sin cerrar la cámara */}
                {isLockPickerOpen && (
                    <div className="mt-2 p-2.5 rounded-xl bg-slate-900 border border-slate-700 space-y-2">
                        <div className="flex flex-wrap gap-1.5">
                            {quickFrequentItems.map((qItem) => (
                                <button
                                    key={`lock-${qItem.categoryId}-${qItem.name}-${qItem.type || ''}`}
                                    type="button"
                                    onClick={() => {
                                        setLockedPreset({
                                            categoryId: qItem.categoryId,
                                            name: qItem.name,
                                            type: qItem.type || null
                                        });
                                        recordClassificationUsage(qItem.categoryId, qItem.name, qItem.type || null);
                                        setIsLockPickerOpen(false);
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-600 border border-slate-700 text-[11px] font-semibold text-slate-200"
                                >
                                    {qItem.label}
                                </button>
                            ))}
                        </div>

                        <div className="grid grid-cols-2 gap-1.5">
                            {DEFAULT_CATEGORIES.map((cat) => (
                                <button
                                    key={`lock-cat-${cat.id}`}
                                    type="button"
                                    onClick={() => setLockPickerCat(cat.id)}
                                    className={`py-1 px-2 rounded-lg text-[11px] font-semibold border ${
                                        lockPickerCat === cat.id
                                            ? 'bg-blue-600 border-blue-500 text-white'
                                            : 'bg-slate-800 border-slate-700 text-slate-300'
                                    }`}
                                >
                                    {cat.name}
                                </button>
                            ))}
                        </div>

                        <select
                            value=""
                            onChange={(e) => {
                                const chosen = e.target.value;
                                if (!chosen) return;
                                setLockedPreset({ categoryId: lockPickerCat, name: chosen, type: null });
                                recordClassificationUsage(lockPickerCat, chosen, null);
                                setIsLockPickerOpen(false);
                            }}
                            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[16px] sm:text-xs text-white"
                        >
                            <option value="">Elegir otro del catálogo...</option>
                            {(CATALOG_ITEMS[lockPickerCat] || []).map((opt) => (
                                <option key={`lock-opt-${opt.name}`} value={opt.name}>
                                    {opt.name}
                                </option>
                            ))}
                        </select>

                        {lockedPreset?.name === 'Extintor' && (
                            <div className="flex items-center gap-1.5">
                                <span className="text-[11px] text-slate-400">Subtipo:</span>
                                {['PQS', 'K', 'CO2'].map((t) => (
                                    <button
                                        key={`lock-type-${t}`}
                                        type="button"
                                        onClick={() => {
                                            setLockedPreset((prev) => ({ ...prev, type: t }));
                                            setIsLockPickerOpen(false);
                                        }}
                                        className={`px-2 py-0.5 rounded text-[11px] font-bold border ${
                                            lockedPreset.type === t
                                                ? 'bg-indigo-600 border-indigo-400 text-white'
                                                : 'bg-slate-800 border-slate-700 text-slate-300'
                                        }`}
                                    >
                                        {t}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
            )}

            {/* Barra de selección múltiple (Incremento 3) */}
            {captures.length > 0 && (
                <div className="bg-slate-900 border-b border-slate-800 px-3 py-1.5 flex items-center justify-between gap-2 shrink-0">
                    <button
                        type="button"
                        onClick={() => {
                            setIsSelectionMode((v) => !v);
                            setSelectedIds(new Set());
                            setBulkCatalogOpen(false);
                        }}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                            isSelectionMode
                                ? 'bg-blue-600 text-white'
                                : 'bg-slate-800 text-slate-300 hover:text-white'
                        }`}
                    >
                        <CheckSquare size={14} />
                        {isSelectionMode ? `Selección (${selectedIds.size})` : 'Selección múltiple'}
                    </button>

                    {isSelectionMode && (
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => setSelectedIds(new Set(captures.map((c) => c.captureId)))}
                                className="text-[11px] font-semibold text-blue-400 hover:text-blue-300"
                            >
                                Todas
                            </button>
                            <button
                                type="button"
                                onClick={() => setSelectedIds(new Set())}
                                className="text-[11px] font-semibold text-slate-400 hover:text-slate-200"
                            >
                                Ninguna
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* Lista en vivo: primero pendientes, abajo clasificadas contraídas */}
            <div className="flex-1 overflow-y-auto bg-slate-900 px-3 py-3 space-y-2.5">
                {captures.length === 0 ? (
                    <div className="text-center py-8 text-slate-400 text-sm">
                        Toca el botón blanco para capturar fotos consecutivamente sin cerrar la cámara.
                    </div>
                ) : (
                    <>
                        {pendingCaptures.map(renderCaptureCard)}

                        {completedCaptures.length > 0 && (
                            <div className="pt-2 space-y-2">
                                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 px-1">
                                    Clasificadas ({completedCaptures.length}) — toca para editar
                                </div>
                                {completedCaptures.map(renderCaptureCard)}
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* Panel de acciones masivas cuando hay fotos seleccionadas */}
            {isSelectionMode && selectedIds.size > 0 && (
                <div className="bg-slate-950 border-t border-blue-500/40 px-3 py-2.5 space-y-2 shrink-0">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-blue-300">
                            Aplicar a {selectedIds.size} foto(s):
                        </span>
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                onClick={() => setBulkCatalogOpen((v) => !v)}
                                className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold"
                            >
                                {bulkCatalogOpen ? 'Ocultar catálogo' : 'Elegir elemento'}
                            </button>
                            <button
                                type="button"
                                onClick={handleBulkDeleteSelected}
                                className={`px-2.5 py-1 rounded-lg text-white text-[11px] font-bold inline-flex items-center gap-1 transition-colors ${
                                    confirmBulkDelete
                                        ? 'bg-red-700 ring-2 ring-red-400'
                                        : 'bg-rose-600/90 hover:bg-rose-600'
                                }`}
                            >
                                <Trash2 size={12} /> {confirmBulkDelete ? '¿Seguro? Tocar' : 'Borrar'}
                            </button>
                        </div>
                    </div>

                    {/* Chips rápidos para asignación masiva */}
                    <div className="flex flex-wrap gap-1.5">
                        {quickFrequentItems.map((qItem) => (
                            <button
                                key={`bulk-${qItem.categoryId}-${qItem.name}-${qItem.type || ''}`}
                                type="button"
                                onClick={() => handleBulkAssignClassification(qItem)}
                                className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-blue-600 border border-slate-700 text-[11px] font-semibold text-slate-200"
                            >
                                {qItem.label}
                            </button>
                        ))}
                    </div>

                    {bulkCatalogOpen && (
                        <div className="p-2 rounded-lg bg-slate-900 border border-slate-700 space-y-1.5">
                            <div className="grid grid-cols-2 gap-1.5">
                                {DEFAULT_CATEGORIES.map((cat) => (
                                    <button
                                        key={`bulk-cat-${cat.id}`}
                                        type="button"
                                        onClick={() => setBulkCat(cat.id)}
                                        className={`py-1 rounded text-[11px] font-semibold border ${
                                            bulkCat === cat.id
                                                ? 'bg-blue-600 border-blue-500 text-white'
                                                : 'bg-slate-800 border-slate-700 text-slate-300'
                                        }`}
                                    >
                                        {cat.name}
                                    </button>
                                ))}
                            </div>
                            <select
                                value=""
                                onChange={(e) => {
                                    if (!e.target.value) return;
                                    handleBulkAssignClassification({
                                        categoryId: bulkCat,
                                        name: e.target.value,
                                        type: null
                                    });
                                }}
                                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-2 py-1.5 text-[16px] sm:text-xs text-white"
                            >
                                <option value="">Selecciona del catálogo...</option>
                                {(CATALOG_ITEMS[bulkCat] || []).map((opt) => (
                                    <option key={`bulk-opt-${opt.name}`} value={opt.name}>
                                        {opt.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}

                    {/* Estado común en lote */}
                    <div className="grid grid-cols-3 gap-1.5">
                        {[
                            { id: ITEM_STATUSES.GOOD, cls: 'bg-emerald-600/90 hover:bg-emerald-600 text-white' },
                            { id: ITEM_STATUSES.REGULAR, cls: 'bg-amber-600/90 hover:bg-amber-600 text-white' },
                            { id: ITEM_STATUSES.BAD, cls: 'bg-rose-600/90 hover:bg-rose-600 text-white' }
                        ].map((st) => (
                            <button
                                key={`bulk-st-${st.id}`}
                                type="button"
                                onClick={() => handleBulkAssignStatus(st.id)}
                                className={`py-1.5 rounded-lg text-[11px] font-bold ${st.cls}`}
                            >
                                Estado: {STATUS_LABELS[st.id].label}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {/* Aviso explícito de éxito o error (sin alert bloqueante) */}
            {commitFeedback && (
                <div
                    className={`px-4 py-2 text-xs font-bold text-center shrink-0 space-y-1.5 ${
                        commitFeedback.type === 'success'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-rose-600 text-white'
                    }`}
                >
                    <p>{commitFeedback.message}</p>
                    {offerOfflineSave && (
                        <button
                            type="button"
                            onClick={() => handleConfirmAll(true)}
                            disabled={isCommitting}
                            className="px-3 py-1 rounded-lg bg-white text-rose-700 text-xs font-extrabold shadow"
                        >
                            Guardar Offline ahora (sincronizar al salir)
                        </button>
                    )}
                </div>
            )}

            {/* Footer con safe-area iOS */}
            <footer
                className="px-4 pt-2.5 bg-slate-950 border-t border-slate-800 flex items-center justify-between gap-3 shrink-0"
                style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
            >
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
                    onClick={() => handleConfirmAll(false)}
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

            {/* Zoom simple */}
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
