import React, { useState } from 'react';
import { Trash2, FileText, Check, X, Camera, Pencil } from 'lucide-react';
import { Button } from '../ui/Button';
import { PhotoEvidenceModal } from './PhotoEvidenceModal';
import {
    STATUS_LABELS,
    SPECIAL_ZONE_CHANGE,
    DEFAULT_CATEGORIES,
    CATALOG_ITEMS,
    ITEM_STATUSES
} from '../../data/constants';
import './ChecklistRow.css';

export function ChecklistRow({ item, onUpdate, onDelete }) {
    const [isEditingNotes, setIsEditingNotes] = useState(false);
    const [isEditingItem, setIsEditingItem] = useState(false);
    const [isPhotoModalOpen, setIsPhotoModalOpen] = useState(false);
    const [notesDraft, setNotesDraft] = useState(item.notes || '');

    const [editCategory, setEditCategory] = useState(item.categoryId || 'signage');
    const [editName, setEditName] = useState(item.name || '');
    const [editType, setEditType] = useState(item.type || null);
    const [editStatus, setEditStatus] = useState(item.status || ITEM_STATUSES.GOOD);

    const statusConfig = STATUS_LABELS[item.status] || STATUS_LABELS['good'];

    const handleSaveNotes = () => {
        onUpdate({ ...item, notes: notesDraft.trim() || undefined });
        setIsEditingNotes(false);
    };

    const handleCancelNotes = () => {
        setNotesDraft(item.notes || '');
        setIsEditingNotes(false);
    };

    const handleDelete = () => {
        if (window.confirm("¿Estás seguro de que deseas eliminar este elemento? Esta acción no se puede deshacer.")) {
            onDelete(item.id);
        }
    };

    const handleOpenEditItem = () => {
        setEditCategory(item.categoryId || 'signage');
        setEditName(item.name || '');
        setEditType(item.type || null);
        setEditStatus(item.status || ITEM_STATUSES.GOOD);
        setIsEditingItem(!isEditingItem);
    };

    const handleSaveEditItem = () => {
        if (!editName) return;
        onUpdate({
            ...item,
            categoryId: editCategory,
            name: editName,
            type: editType || null,
            status: editStatus
        });
        setIsEditingItem(false);
    };

    const editCatalogOptions = CATALOG_ITEMS[editCategory] || [];
    const selectedEditCatalog = editCatalogOptions.find((c) => c.name === editName);

    return (
        <div className={`checklist-row-wrapper status-border-${item.status}`}>
            <div className="checklist-row-item">
                {/* ... (rest of the structure remains similar, focusing on actions) ... */}
                {/* Info */}
                <div className={`status-dot ${item.status}`} title={statusConfig.label}></div>
                <div className="row-info">
                    <div className="row-main">
                        <span className="row-location">{item.name}</span>
                        {item.type && <span className="row-type-badge">{item.type}</span>}
                    </div>
                    <div className="row-meta">
                        <span className="meta-qty">Can: <strong>{item.count}</strong></span>
                        {item.location !== SPECIAL_ZONE_CHANGE && (
                            <>
                                <span className="meta-sep">•</span>
                                <span className={`meta-status status-text-${item.status}`}>{statusConfig.label}</span>
                            </>
                        )}
                    </div>
                </div>

                {/* Actions - OPTIMIZED FOR MOBILE */}
                <div className="row-actions gap-3 md:gap-2"> {/* Increased gap for mobile, reduced for desktop if needed */}
                    <div className="mini-counter">
                        <button className="mini-btn p-2 md:p-1" onClick={() => {
                            const newCount = Math.max(0, item.count - 1);
                            const updates = { ...item, count: newCount };
                            if (Array.isArray(item.photos)) {
                                updates.photos = item.photos.slice(0, newCount);
                            }
                            onUpdate(updates);
                        }}>-</button>
                        <span className="mini-val text-lg">{item.count}</span>
                        <button className="mini-btn p-2 md:p-1" onClick={() => onUpdate({ ...item, count: item.count + 1 })}>+</button>
                    </div>

                    <Button
                        variant="ghost"
                        size="sm"
                        className={`row-action-btn p-3 h-10 w-10 md:h-8 md:w-8 md:p-1.5 ${isEditingNotes || item.notes ? 'active-note' : ''}`} // Increased touch target
                        onClick={() => setIsEditingNotes(!isEditingNotes)}
                        title={item.notes ? "Editar observación" : "Agregar observación"}
                    >
                        <FileText size={18} /> {/* Slightly larger icon */}
                    </Button>

                    <Button
                        variant="ghost"
                        size="sm"
                        className={`row-action-btn p-3 h-10 w-10 md:h-8 md:w-8 md:p-1.5 ${item.photos && item.photos.some(Boolean) ? 'text-emerald-600 bg-emerald-50' : ''}`}
                        onClick={() => setIsPhotoModalOpen(true)}
                        title="Evidencia Fotográfica"
                    >
                        <Camera size={18} />
                    </Button>

                    {item.location !== SPECIAL_ZONE_CHANGE && (
                        <Button
                            variant="ghost"
                            size="sm"
                            className={`row-action-btn p-3 h-10 w-10 md:h-8 md:w-8 md:p-1.5 ${isEditingItem ? 'text-blue-600 bg-blue-50' : ''}`}
                            onClick={handleOpenEditItem}
                            title="Editar elemento o estado"
                        >
                            <Pencil size={18} />
                        </Button>
                    )}

                    <Button
                        variant="ghost"
                        size="sm"
                        className="row-action-btn delete p-3 h-10 w-10 md:h-8 md:w-8 md:p-1.5"
                        onClick={handleDelete} // Using new handler
                    >
                        <Trash2 size={18} />
                    </Button>
                </div>
            </div>

            {/* Inline Item Editor (Category, Name, Type, Status) */}
            {isEditingItem && (
                <div className="mt-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-3 animate-fade-in">
                    <div className="grid grid-cols-2 gap-2">
                        {DEFAULT_CATEGORIES.map((cat) => (
                            <button
                                key={cat.id}
                                type="button"
                                onClick={() => {
                                    setEditCategory(cat.id);
                                    const first = CATALOG_ITEMS[cat.id]?.[0];
                                    setEditName(first?.name || '');
                                    setEditType(null);
                                }}
                                className={`py-1.5 px-2 rounded-lg text-xs font-semibold border transition-colors ${
                                    editCategory === cat.id
                                        ? 'bg-primary text-white border-primary'
                                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                                }`}
                            >
                                {cat.name}
                            </button>
                        ))}
                    </div>

                    <select
                        value={editName}
                        onChange={(e) => {
                            setEditName(e.target.value);
                            setEditType(null);
                        }}
                        className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-900 dark:text-white"
                    >
                        {editCatalogOptions.map((opt) => (
                            <option key={opt.name} value={opt.name}>
                                {opt.name}
                            </option>
                        ))}
                    </select>

                    {selectedEditCatalog?.requiresType && (
                        <div className="flex flex-wrap gap-1.5 items-center">
                            <span className="text-xs text-slate-500 mr-1">Tipo:</span>
                            <button
                                type="button"
                                onClick={() => setEditType(null)}
                                className={`px-2.5 py-1 rounded text-xs font-semibold border ${
                                    !editType
                                        ? 'bg-slate-700 text-white border-slate-700'
                                        : 'bg-white dark:bg-slate-900 border-slate-200 text-slate-600'
                                }`}
                            >
                                Sin esp.
                            </button>
                            {selectedEditCatalog.options.map((opt) => (
                                <button
                                    key={opt}
                                    type="button"
                                    onClick={() => setEditType(opt)}
                                    className={`px-2.5 py-1 rounded text-xs font-bold border ${
                                        editType === opt
                                            ? 'bg-indigo-600 text-white border-indigo-600'
                                            : 'bg-white dark:bg-slate-900 border-slate-200 text-slate-700'
                                    }`}
                                >
                                    {opt}
                                </button>
                            ))}
                        </div>
                    )}

                    <div className="grid grid-cols-3 gap-2">
                        {[
                            { id: ITEM_STATUSES.GOOD, active: 'bg-emerald-600 text-white border-emerald-600' },
                            { id: ITEM_STATUSES.REGULAR, active: 'bg-amber-600 text-white border-amber-600' },
                            { id: ITEM_STATUSES.BAD, active: 'bg-rose-600 text-white border-rose-600' }
                        ].map((st) => (
                            <button
                                key={st.id}
                                type="button"
                                onClick={() => setEditStatus(st.id)}
                                className={`py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                                    editStatus === st.id
                                        ? st.active
                                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                                }`}
                            >
                                {STATUS_LABELS[st.id].label}
                            </button>
                        ))}
                    </div>

                    <div className="flex justify-end gap-2">
                        <Button size="sm" variant="ghost" onClick={() => setIsEditingItem(false)}>
                            <X size={14} className="mr-1" /> Cancelar
                        </Button>
                        <Button size="sm" onClick={handleSaveEditItem} className="bg-primary text-white">
                            <Check size={14} className="mr-1" /> Guardar cambios
                        </Button>
                    </div>
                </div>
            )}

            {/* Inline Notes Editor */}
            {isEditingNotes && (
                <div className="row-notes-editor animate-fade-in">
                    <div className="notes-input-wrapper">
                        <textarea
                            className="row-notes-input"
                            placeholder="Escribe una observación para esta ubicación..."
                            value={notesDraft}
                            onChange={(e) => setNotesDraft(e.target.value)}
                            rows={2}
                            autoFocus
                        />
                        <div className="notes-tools">
                            <Button size="sm" variant="ghost" onClick={handleCancelNotes} className="notes-tool-btn cancel">
                                <X size={14} />
                            </Button>
                            <Button size="sm" onClick={handleSaveNotes} className="notes-tool-btn save">
                                <Check size={14} /> Guardar
                            </Button>
                        </div>
                    </div>
                </div>
            )}

            {/* Read-only Notes View */}
            {item.notes && !isEditingNotes && (
                <div className="row-notes-preview" onClick={() => setIsEditingNotes(true)}>
                    <span className="notes-icon">📝</span>
                    <span className="notes-text">{item.notes}</span>
                </div>
            )}

            <PhotoEvidenceModal
                isOpen={isPhotoModalOpen}
                onClose={() => setIsPhotoModalOpen(false)}
                item={item}
                onUpdate={onUpdate}
            />
        </div>
    );
}
