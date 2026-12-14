import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Edit2, Plus, Search, Trash2, X } from 'lucide-react';

export interface UnlimitedSearchMultiSelectProps {
  value: string;
  onChange: (nextPrimaryValue: string) => void;
  selectedValues?: string[];
  onChangeSelectedValues?: (nextSelected: string[]) => void;
  options: string[];
  placeholder?: string;
  searchPlaceholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  required?: boolean;
  uppercase?: boolean;
  multiline?: boolean;
  rows?: number;
  multiSelect?: boolean;
  storageKey?: string;
  onAddOption?: (newVal: string) => void | Promise<unknown>;
  onEditOption?: (oldVal: string, newVal: string) => void | Promise<unknown>;
  onDeleteOption?: (val: string) => void | Promise<unknown>;
  className?: string;
  inputClassName?: string;
}

function loadLocalCustomOptions(storageKey?: string): string[] {
  if (!storageKey || typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function saveLocalCustomOptions(storageKey: string | undefined, items: string[]): void {
  if (!storageKey || typeof window === 'undefined') return;
  try {
    const clean = Array.from(new Set(items.map((x) => String(x || '').trim()).filter(Boolean)));
    window.localStorage.setItem(storageKey, JSON.stringify(clean));
  } catch {
    // Ignore quota errors cleanly
  }
}

const UnlimitedSearchMultiSelectInner: React.FC<UnlimitedSearchMultiSelectProps> = ({
  value,
  onChange,
  selectedValues = [],
  onChangeSelectedValues,
  options,
  placeholder = '',
  searchPlaceholder = 'Search unlimited options...',
  ariaLabel,
  disabled = false,
  required = false,
  uppercase = false,
  multiline = false,
  rows = 2,
  multiSelect = true,
  storageKey,
  onAddOption,
  onEditOption,
  onDeleteOption,
  className = '',
  inputClassName = '',
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [newOptionText, setNewOptionText] = useState('');
  const [editingTarget, setEditingTarget] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [customOptions, setCustomOptions] = useState<string[]>(() =>
    loadLocalCustomOptions(storageKey)
  );

  useEffect(() => {
    setCustomOptions(loadLocalCustomOptions(storageKey));
  }, [storageKey]);

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setEditingTarget(null);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, []);

  // Merge caller options + currently selected values + user custom options (NO item limit)
  const mergedOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ label: string; lower: string; isCustom: boolean }> = [];
    const customSet = new Set(customOptions.map((c) => c.toLowerCase()));

    const pushOpt = (raw: string, isCustomHint = false) => {
      const clean = String(raw || '').trim();
      if (!clean) return;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) return;
      seen.add(lower);
      out.push({ label: clean, lower, isCustom: isCustomHint || customSet.has(lower) });
    };

    for (const opt of options) pushOpt(opt, false);
    for (const co of customOptions) pushOpt(co, true);
    if (value.trim()) pushOpt(value, false);
    for (const sv of selectedValues) pushOpt(sv, false);

    out.sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true })
    );
    return out;
  }, [options, customOptions, value, selectedValues]);

  // Normalized selected set (always includes primary value if non-empty)
  const selectedList = useMemo(() => {
    const cleanSet = new Map<string, string>();
    if (value.trim()) {
      cleanSet.set(value.trim().toLowerCase(), value.trim());
    }
    for (const s of selectedValues) {
      const clean = String(s || '').trim();
      if (clean) cleanSet.set(clean.toLowerCase(), clean);
    }
    return Array.from(cleanSet.values());
  }, [value, selectedValues]);

  const selectedLowerSet = useMemo(
    () => new Set(selectedList.map((s) => s.toLowerCase())),
    [selectedList]
  );

  // Filter across ALL unlimited options without artificial slicing
  const filteredOptions = useMemo(() => {
    const tokens = searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return mergedOptions;
    return mergedOptions.filter((opt) => tokens.every((t) => opt.lower.includes(t)));
  }, [mergedOptions, searchQuery]);

  const applySelectionList = (nextList: string[], preferredPrimary?: string) => {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const item of nextList) {
      const clean = uppercase ? item.trim().toUpperCase() : item.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      unique.push(clean);
    }

    const nextPrimary =
      preferredPrimary && unique.some((u) => u.toLowerCase() === preferredPrimary.toLowerCase())
        ? preferredPrimary
        : unique[0] || '';

    onChange(nextPrimary);
    onChangeSelectedValues?.(unique);
  };

  const toggleMultiOption = (optLabel: string) => {
    const norm = uppercase ? optLabel.trim().toUpperCase() : optLabel.trim();
    const lower = norm.toLowerCase();
    if (!multiSelect) {
      applySelectionList([norm], norm);
      setOpen(false);
      return;
    }
    if (selectedLowerSet.has(lower)) {
      const remaining = selectedList.filter((s) => s.toLowerCase() !== lower);
      applySelectionList(remaining);
    } else {
      const next = [...selectedList, norm];
      const nextPrimary = value.trim() ? value : norm;
      applySelectionList(next, nextPrimary);
    }
  };

  const handleAddUnlimitedOption = async (rawCandidate: string) => {
    const clean = (uppercase ? rawCandidate.toUpperCase() : rawCandidate).trim();
    if (!clean) return;
    if (onAddOption) {
      await onAddOption(clean);
    }
    if (storageKey) {
      const nextCustom = [...customOptions, clean];
      setCustomOptions(nextCustom);
      saveLocalCustomOptions(storageKey, nextCustom);
    }
    if (multiSelect) {
      const next = selectedLowerSet.has(clean.toLowerCase())
        ? selectedList
        : [...selectedList, clean];
      applySelectionList(next, value.trim() || clean);
    } else {
      applySelectionList([clean], clean);
      setOpen(false);
    }
    setNewOptionText('');
    setSearchQuery('');
  };

  const handleSaveEditedOption = async () => {
    if (!editingTarget) return;
    const clean = (uppercase ? editingDraft.toUpperCase() : editingDraft).trim();
    if (!clean) return;
    if (onEditOption) {
      await onEditOption(editingTarget, clean);
    }
    if (storageKey) {
      const nextCustom = customOptions.map((c) => (c === editingTarget ? clean : c));
      if (!nextCustom.includes(clean)) nextCustom.push(clean);
      setCustomOptions(nextCustom);
      saveLocalCustomOptions(storageKey, nextCustom);
    }
    const targetLower = editingTarget.toLowerCase();
    if (selectedLowerSet.has(targetLower)) {
      const nextSel = selectedList.map((s) => (s.toLowerCase() === targetLower ? clean : s));
      const nextPrim = value.trim().toLowerCase() === targetLower ? clean : value;
      applySelectionList(nextSel, nextPrim);
    }
    setEditingTarget(null);
    setEditingDraft('');
  };

  const handleDeleteSavedOption = async (optLabel: string) => {
    if (onDeleteOption) {
      await onDeleteOption(optLabel);
    }
    if (storageKey) {
      const nextCustom = customOptions.filter((c) => c.toLowerCase() !== optLabel.toLowerCase());
      setCustomOptions(nextCustom);
      saveLocalCustomOptions(storageKey, nextCustom);
    }
  };

  const extraSelectedCount = Math.max(0, selectedList.length - (value.trim() ? 1 : 0));

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <div className="relative flex items-stretch">
        {multiline ? (
          <textarea
            aria-label={ariaLabel}
            required={required}
            disabled={disabled}
            rows={rows}
            value={value}
            placeholder={placeholder}
            onChange={(e) => {
              const next = uppercase ? e.target.value.toUpperCase() : e.target.value;
              onChange(next);
              if (onChangeSelectedValues) {
                const others = selectedList.filter(
                  (s) => s.toLowerCase() !== value.trim().toLowerCase()
                );
                onChangeSelectedValues(next.trim() ? [next.trim(), ...others] : others);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'F4' || (e.altKey && e.key === 'ArrowDown')) {
                e.preventDefault();
                if (!disabled) setOpen((v) => !v);
              } else if (e.key === 'Escape') {
                setOpen(false);
              }
            }}
            className={`w-full bg-white text-slate-950 font-medium text-xs leading-[1.35] px-2 py-1 pr-14 border border-slate-500 rounded-none focus:outline-none focus:ring-2 focus:ring-cyan-400 resize-none disabled:bg-slate-200 ${
              uppercase ? 'uppercase' : ''
            } ${inputClassName}`}
          />
        ) : (
          <input
            type="text"
            aria-label={ariaLabel}
            required={required}
            disabled={disabled}
            value={value}
            placeholder={placeholder}
            onChange={(e) => {
              const next = uppercase ? e.target.value.toUpperCase() : e.target.value;
              onChange(next);
              if (onChangeSelectedValues) {
                const others = selectedList.filter(
                  (s) => s.toLowerCase() !== value.trim().toLowerCase()
                );
                onChangeSelectedValues(next.trim() ? [next.trim(), ...others] : others);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'F4' || (e.altKey && e.key === 'ArrowDown')) {
                e.preventDefault();
                if (!disabled) setOpen((v) => !v);
              } else if (e.key === 'Escape') {
                setOpen(false);
              }
            }}
            className={`w-full h-[26px] bg-white text-slate-950 font-medium text-xs px-2 pr-14 border border-slate-500 rounded-none focus:outline-none focus:ring-2 focus:ring-cyan-400 disabled:bg-slate-200 ${
              uppercase ? 'uppercase' : ''
            } ${inputClassName}`}
          />
        )}

        <div
          className={`absolute right-1 ${
            multiline ? 'top-1' : 'top-1/2 -translate-y-1/2'
          } flex items-center gap-0.5`}
        >
          {multiSelect && extraSelectedCount > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setOpen((v) => !v);
                setTimeout(() => searchInputRef.current?.focus(), 20);
              }}
              className="px-1 py-0.2 bg-cyan-700 text-white text-[10px] font-extrabold leading-tight cursor-pointer"
              title={`${selectedList.length} values selected (click to view/edit multi-select)`}
            >
              +{extraSelectedCount}
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onClick={() => {
              const nextOpen = !open;
              setOpen(nextOpen);
              if (nextOpen) {
                setTimeout(() => searchInputRef.current?.focus(), 20);
              }
            }}
            className="p-0.5 text-slate-600 hover:text-blue-800 cursor-pointer disabled:opacity-40"
            title="Searchable Multi-Select Dropdown (Unlimited Options)"
          >
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {/* Multi-selected additional items summary line (only when >1 items chosen) */}
      {multiSelect && selectedList.length > 1 && (
        <div className="mt-0.5 flex flex-wrap items-center gap-1 bg-slate-900/20 px-1.5 py-0.5 text-[10px] text-white">
          <span className="font-bold text-cyan-200">
            Selected ({selectedList.length}):
          </span>
          {selectedList.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-1 bg-white/95 text-slate-900 px-1.5 py-0.5 font-semibold"
            >
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange(item)}
                className="hover:text-blue-700 cursor-pointer"
                title="Set as primary displayed value"
              >
                {item}
              </button>
              {!disabled && (
                <button
                  type="button"
                  onClick={() =>
                    applySelectionList(
                      selectedList.filter((s) => s.toLowerCase() !== item.toLowerCase())
                    )
                  }
                  className="text-slate-500 hover:text-rose-700 cursor-pointer"
                  title="Remove"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      {/* Searchable Multi-Select Popover (Unlimited Options) */}
      {open && !disabled && (
        <div className="absolute left-0 min-w-[290px] w-full max-w-[440px] mt-0.5 z-50 bg-white border-2 border-[#0D47A1] shadow-2xl text-xs text-slate-900">
          {/* Live Search Header */}
          <div className="p-1.5 bg-slate-100 border-b border-slate-300 flex items-center gap-1.5">
            <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setOpen(false);
                } else if (e.key === 'Enter' && searchQuery.trim() && filteredOptions.length === 0) {
                  e.preventDefault();
                  void handleAddUnlimitedOption(searchQuery);
                }
              }}
              placeholder={searchPlaceholder}
              className="flex-1 min-w-0 bg-white px-2 py-1 border border-slate-300 text-xs focus:outline-none focus:border-blue-600"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="p-0.5 text-slate-400 hover:text-slate-800 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Add Unlimited New Option Bar */}
          <div className="p-1.5 bg-blue-50/70 border-b border-slate-200 flex items-center gap-1">
            <input
              type="text"
              value={newOptionText}
              onChange={(e) => setNewOptionText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleAddUnlimitedOption(newOptionText);
                }
              }}
              placeholder="Add unlimited new option..."
              className="flex-1 min-w-0 bg-white px-2 py-1 border border-blue-300 text-[11px] focus:outline-none focus:border-blue-600"
            />
            <button
              type="button"
              onClick={() => void handleAddUnlimitedOption(newOptionText || searchQuery)}
              className="inline-flex items-center gap-1 px-2 py-1 bg-[#0D47A1] hover:bg-blue-900 text-white text-[11px] font-bold cursor-pointer shrink-0"
            >
              <Plus className="w-3 h-3" />
              Add Option
            </button>
          </div>

          {/* Unlimited Options List with Multi-Select Checkboxes */}
          <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
            {filteredOptions.length === 0 ? (
              <div className="p-2.5 text-slate-600 text-[11px] space-y-1.5">
                <div>No existing option matches "{searchQuery}".</div>
                {searchQuery.trim() && (
                  <button
                    type="button"
                    onClick={() => void handleAddUnlimitedOption(searchQuery)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-700 text-white font-bold cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add "{searchQuery.trim()}"
                  </button>
                )}
              </div>
            ) : (
              filteredOptions.map((optObj, idx) => {
                const isSelected = selectedLowerSet.has(optObj.lower);
                const canModifyThis = Boolean(
                  (onEditOption || onDeleteOption || storageKey) &&
                    (optObj.isCustom || Boolean(onEditOption) || Boolean(onDeleteOption))
                );
                return (
                  <div
                    key={`${optObj.label}_${idx}`}
                    className={`flex items-center justify-between gap-1.5 px-2 py-1.5 hover:bg-blue-50/70 ${
                      isSelected ? 'bg-cyan-50 font-semibold text-slate-950' : 'text-slate-800'
                    }`}
                  >
                    {editingTarget === optObj.label ? (
                      <div className="flex items-center gap-1 flex-1 min-w-0">
                        <input
                          type="text"
                          value={editingDraft}
                          onChange={(e) => setEditingDraft(e.target.value)}
                          className="flex-1 min-w-0 px-1.5 py-0.5 border border-blue-500 text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveEditedOption()}
                          className="px-2 py-0.5 bg-blue-700 text-white text-[10px] font-bold cursor-pointer"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => toggleMultiOption(optObj.label)}
                          className="flex items-center gap-2 text-left flex-1 min-w-0 cursor-pointer"
                        >
                          {multiSelect && (
                            <span
                              className={`w-3.5 h-3.5 border flex items-center justify-center shrink-0 ${
                                isSelected
                                  ? 'bg-[#0D47A1] border-[#0D47A1] text-white'
                                  : 'bg-white border-slate-400'
                              }`}
                            >
                              {isSelected && <Check className="w-2.5 h-2.5" />}
                            </span>
                          )}
                          <span className="truncate">{optObj.label}</span>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          {canModifyThis && (onEditOption || optObj.isCustom) && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTarget(optObj.label);
                                setEditingDraft(optObj.label);
                              }}
                              className="p-0.5 text-slate-400 hover:text-blue-700 cursor-pointer"
                              title="Edit option"
                            >
                              <Edit2 className="w-3 h-3" />
                            </button>
                          )}
                          {canModifyThis && (onDeleteOption || optObj.isCustom) && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteSavedOption(optObj.label)}
                              className="p-0.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                              title="Delete option"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="px-2 py-1 bg-slate-100 border-t border-slate-200 flex items-center justify-between text-[10px] text-slate-600">
            <span>
              {filteredOptions.length} options (Unlimited) · {selectedList.length} selected
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-2 py-0.5 bg-slate-800 text-white font-bold cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export const UnlimitedSearchMultiSelect = React.memo(UnlimitedSearchMultiSelectInner);
