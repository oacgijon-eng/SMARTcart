import React, { useState, useMemo, useRef, useEffect } from 'react';
import { Item, Location, CartItem, Technique } from '../types';
import { Modal, Button } from './UI';
import { toast } from 'sonner';
import {
  Search,
  X,
  Box,
  MapPin,
  Warehouse,
  ChevronRight,
  Calendar,
  AlertTriangle,
  Tag,
  Stethoscope,
  Mic,
  MicOff
} from 'lucide-react';

interface MaterialSearchProps {
  inventory: Item[];
  locations: Location[];
  cartContents: CartItem[];
  techniques?: Technique[];
  onSelectTechnique?: (technique: Technique) => void;
}

interface ResolvedMaterialLocation {
  id: string;
  name: string;
  color: string;
  isCart: boolean;
  stockIdeal: number;
  nextExpiryDate?: string;
}

interface IndexedMaterial {
  item: Item;
  cartLocations: ResolvedMaterialLocation[];
  warehouseLocations: ResolvedMaterialLocation[];
  allLocations: ResolvedMaterialLocation[];
  searchName: string;
  searchCategory: string;
  searchRef: string;
  searchLocations: string;
}

const normalizeText = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const SEARCH_STOP_WORDS = new Set([
  'de', 'del', 'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas',
  'en', 'para', 'con', 'por', 'y', 'al'
]);

const cleanVoiceTranscript = (raw: string): string => {
  const cleaned = raw.replace(/[.,;!?¿¡]+$/g, '').trim();
  const stripped = cleaned.replace(
    /^(?:hola\s+)?(?:por\s+favor\s+)?(?:d[oó]nde\s+est[aá]n?|b[uú]scame|buscar|busca|necesito|quiero|dame|hay|tienes|tr[aá]eme)\s+(?:(?:el|la|los|las|un|una|unos|unas)\s+)?/i,
    ''
  ).trim();
  return stripped || cleaned;
};

const formatExpiryDate = (dateStr: string): string => {
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return dateStr;
};

const getItemExpiryStatus = (dateStr?: string): 'expired' | 'warning' | 'ok' | null => {
  if (!dateStr) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const nextMonth = new Date(today);
  nextMonth.setMonth(today.getMonth() + 1);

  const expiry = new Date(dateStr);
  if (isNaN(expiry.getTime())) return null;
  if (expiry < today) return 'expired';
  if (expiry <= nextMonth) return 'warning';
  return 'ok';
};

export const MaterialSearch: React.FC<MaterialSearchProps> = ({
  inventory,
  locations,
  cartContents,
  techniques = [],
  onSelectTechnique,
}) => {
  const [query, setQuery] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [selectedMaterial, setSelectedMaterial] = useState<IndexedMaterial | null>(null);
  const [isListening, setIsListening] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<any>(null);

  // Initialize Speech Recognition for voice material search
  useEffect(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    const rec = new SpeechRecognition();
    rec.continuous = false;
    rec.lang = 'es-ES';
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      setIsListening(true);
    };

    rec.onend = () => {
      setIsListening(false);
    };

    rec.onerror = (event: any) => {
      console.error('Voice search recognition error:', event);
      setIsListening(false);
      if (event?.error === 'not-allowed' || event?.error === 'service-not-allowed') {
        toast.error('Permiso de micrófono denegado. Actívalo en el navegador para usar la búsqueda por voz.');
      } else if (event?.error === 'no-speech') {
        toast.info('No se detectó voz. Pulsa el micrófono e inténtalo de nuevo.');
      }
    };

    rec.onresult = (event: any) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      const processed = cleanVoiceTranscript(transcript);
      if (processed) {
        setQuery(processed);
        setIsFocused(true);
      }
    };

    recognitionRef.current = rec;

    return () => {
      try {
        rec.abort();
      } catch {
        // Ignore cleanup errors
      }
      recognitionRef.current = null;
    };
  }, []);

  const toggleVoiceSearch = () => {
    if (!recognitionRef.current) {
      toast.warning('La búsqueda por voz requiere un navegador compatible (Chrome, Edge o Safari) y permisos de micrófono.');
      return;
    }

    if (isListening) {
      recognitionRef.current.stop();
    } else {
      try {
        setIsFocused(true);
        recognitionRef.current.start();
      } catch (e) {
        console.error('Voice search start failed:', e);
        setIsListening(false);
      }
    }
  };

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsFocused(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Fast location lookup map
  const locationMap = useMemo(() => {
    const map = new Map<string, Location>();
    locations.forEach((loc) => map.set(loc.id, loc));
    return map;
  }, [locations]);

  // Pre-index all materials with their resolved cart & warehouse locations
  const indexedMaterials = useMemo<IndexedMaterial[]>(() => {
    const isCartHierarchy = (loc: Location): boolean => {
      const visited = new Set<string>();
      let current: Location | undefined = loc;
      while (current && !visited.has(current.id)) {
        visited.add(current.id);
        if ((current.type || '').toUpperCase() === 'CART') return true;
        current = current.parent_id ? locationMap.get(current.parent_id) : undefined;
      }
      return false;
    };

    const resolvePathAndColor = (loc: Location): { fullName: string; color: string } => {
      const names: string[] = [loc.name];
      let color = loc.color || '';
      const visited = new Set<string>([loc.id]);
      let parentId = loc.parent_id;

      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        const parent = locationMap.get(parentId);
        if (!parent) break;
        names.unshift(parent.name);
        if (parent.color) {
          color = parent.color;
        }
        parentId = parent.parent_id;
      }

      return {
        fullName: names.join(' · '),
        color: color || '#16A085',
      };
    };

    const contentsByItem = new Map<string, CartItem[]>();
    cartContents.forEach((ci) => {
      const list = contentsByItem.get(ci.itemId);
      if (list) {
        list.push(ci);
      } else {
        contentsByItem.set(ci.itemId, [ci]);
      }
    });

    return inventory.map((item) => {
      const links = contentsByItem.get(item.id) || [];
      const cartLocations: ResolvedMaterialLocation[] = [];
      const warehouseLocations: ResolvedMaterialLocation[] = [];

      links.forEach((link) => {
        const loc = locationMap.get(link.locationId);
        if (!loc) return;
        const isCart = isCartHierarchy(loc);
        const { fullName, color } = resolvePathAndColor(loc);

        const resolved: ResolvedMaterialLocation = {
          id: link.id,
          name: fullName,
          color,
          isCart,
          stockIdeal: link.stockIdeal,
          nextExpiryDate: link.nextExpiryDate,
        };

        if (isCart) {
          cartLocations.push(resolved);
        } else {
          warehouseLocations.push(resolved);
        }
      });

      cartLocations.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
      warehouseLocations.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));

      const allLocations = [...cartLocations, ...warehouseLocations];

      return {
        item,
        cartLocations,
        warehouseLocations,
        allLocations,
        searchName: normalizeText(item.name || ''),
        searchCategory: normalizeText(item.category || ''),
        searchRef: normalizeText(item.referencia_petitorio || ''),
        searchLocations: normalizeText(allLocations.map((l) => l.name).join(' ')),
      };
    });
  }, [inventory, cartContents, locationMap]);

  // Filter & rank results
  const { results, totalMatches } = useMemo(() => {
    const normalizedQuery = normalizeText(query);
    if (!normalizedQuery) {
      return { results: [] as IndexedMaterial[], totalMatches: 0 };
    }

    const rawTokens = normalizedQuery.split(/\s+/).filter(Boolean);
    const meaningfulTokens = rawTokens.filter((t) => !SEARCH_STOP_WORDS.has(t));
    const tokens = meaningfulTokens.length > 0 ? meaningfulTokens : rawTokens;

    const scored: { entry: IndexedMaterial; score: number }[] = [];

    for (const entry of indexedMaterials) {
      const combined = `${entry.searchName} ${entry.searchRef} ${entry.searchCategory} ${entry.searchLocations}`;
      const matchesAllTokens = tokens.every((token) => combined.includes(token));
      if (!matchesAllTokens) continue;

      let score = 0;
      if (entry.searchName === normalizedQuery) {
        score = 100;
      } else if (entry.searchName.startsWith(normalizedQuery)) {
        score = 80;
      } else if (entry.searchName.includes(normalizedQuery)) {
        score = 60;
      } else if (entry.searchRef && entry.searchRef.includes(normalizedQuery)) {
        score = 55;
      } else if (tokens.every((t) => entry.searchName.includes(t))) {
        score = 45;
      } else if (entry.searchCategory.includes(normalizedQuery)) {
        score = 30;
      } else {
        score = 15;
      }

      // Slight boost for materials with assigned locations
      if (entry.allLocations.length > 0) {
        score += 2;
      }

      scored.push({ entry, score });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.entry.item.name.localeCompare(b.entry.item.name, 'es', { sensitivity: 'base' });
    });

    return {
      results: scored.slice(0, 25).map((s) => s.entry),
      totalMatches: scored.length,
    };
  }, [query, indexedMaterials]);

  // Reset highlighted index when results change
  useEffect(() => {
    setActiveIndex(-1);
  }, [query]);

  // Related techniques for the currently opened material
  const relatedTechniques = useMemo(() => {
    if (!selectedMaterial) return [];
    const targetId = selectedMaterial.item.id;
    return techniques
      .filter((t) => t.items?.some((ki) => ki.itemId === targetId))
      .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
  }, [selectedMaterial, techniques]);

  const showDropdown = isFocused && query.trim().length > 0;

  const handleSelectMaterial = (entry: IndexedMaterial) => {
    if (isListening && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors
      }
    }
    setSelectedMaterial(entry);
    setIsFocused(false);
  };

  const handleClear = () => {
    setQuery('');
    setActiveIndex(-1);
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showDropdown) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev < results.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev > 0 ? prev - 1 : results.length - 1));
    } else if (e.key === 'Enter') {
      if (activeIndex >= 0 && results[activeIndex]) {
        e.preventDefault();
        handleSelectMaterial(results[activeIndex]);
      } else if (results.length === 1) {
        e.preventDefault();
        handleSelectMaterial(results[0]);
      }
    } else if (e.key === 'Escape') {
      setIsFocused(false);
      inputRef.current?.blur();
    }
  };

  const hasMeaningfulCategory = (cat?: string) =>
    Boolean(cat && !['general', 'material'].includes(cat.trim().toLowerCase()));

  return (
    <div ref={containerRef} className="w-full relative z-30">
      {/* Central Search Input Container */}
      <div
        className={`relative flex items-center rounded-2xl bg-white/90 dark:bg-night-card/90 backdrop-blur-xl border-2 transition-all duration-300 ${
          isListening
            ? 'border-red-400 dark:border-red-500 shadow-xl shadow-red-500/15 dark:shadow-black/40 ring-4 ring-red-500/15'
            : isFocused
            ? 'border-clinical-500 shadow-xl shadow-clinical-500/15 dark:shadow-black/40 ring-4 ring-clinical-500/15'
            : 'border-slate-200/90 dark:border-slate-700/80 shadow-lg shadow-slate-200/60 dark:shadow-black/30 hover:border-clinical-300 dark:hover:border-clinical-600'
        }`}
      >
        <div className="pl-4 sm:pl-5 flex items-center pointer-events-none">
          <Search
            size={22}
            className={`transition-colors duration-200 ${
              isListening
                ? 'text-red-500 dark:text-red-400'
                : isFocused || query
                ? 'text-clinical-600 dark:text-clinical-400'
                : 'text-slate-400 dark:text-slate-500'
            }`}
          />
        </div>

        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!isFocused) setIsFocused(true);
          }}
          onFocus={() => setIsFocused(true)}
          onKeyDown={handleKeyDown}
          placeholder={
            isListening
              ? 'Escuchando... di el material que necesitas'
              : 'Buscar material, referencia o ubicación...'
          }
          aria-label="Buscador de materiales"
          autoComplete="off"
          className="w-full bg-transparent pl-3 pr-2 py-4 sm:py-[18px] text-base sm:text-lg text-deep-blue dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none select-text"
        />

        <div className="pr-2.5 sm:pr-3 flex items-center gap-1.5 shrink-0">
          {query && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="Limpiar búsqueda"
              className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
            >
              <X size={18} />
            </button>
          )}

          <button
            type="button"
            onClick={toggleVoiceSearch}
            aria-label={isListening ? 'Detener búsqueda por voz' : 'Buscar material por voz'}
            title={isListening ? 'Detener escucha' : 'Buscar por voz'}
            className={`p-2.5 rounded-xl transition-all active:scale-95 flex items-center justify-center ${
              isListening
                ? 'bg-red-500 hover:bg-red-600 text-white shadow-md shadow-red-500/30 animate-pulse'
                : 'bg-clinical-50 hover:bg-clinical-100 text-clinical-600 dark:bg-clinical-900/30 dark:hover:bg-clinical-900/50 dark:text-clinical-400 border border-clinical-100 dark:border-clinical-800/50'
            }`}
          >
            {isListening ? <MicOff size={20} /> : <Mic size={20} />}
          </button>
        </div>
      </div>

      {/* Results Dropdown Panel */}
      {showDropdown && (
        <div className="absolute left-0 right-0 top-full mt-2 bg-white/95 dark:bg-night-card/95 backdrop-blur-2xl rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-700/80 overflow-hidden z-40">
          {results.length > 0 ? (
            <>
              <div className="max-h-[52vh] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-700/60">
                {results.map((entry, index) => {
                  const { item, allLocations } = entry;
                  const isActive = index === activeIndex;
                  const visibleLocs = allLocations.slice(0, 2);
                  const remainingCount = allLocations.length - visibleLocs.length;

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectMaterial(entry)}
                      onMouseEnter={() => setActiveIndex(index)}
                      className={`w-full flex items-center gap-3.5 p-3.5 text-left transition-colors ${
                        isActive
                          ? 'bg-clinical-50/80 dark:bg-clinical-900/25'
                          : 'hover:bg-slate-50/90 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      {/* Thumbnail */}
                      <div className="w-12 h-12 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0 overflow-hidden p-1">
                        {item.imageUrl ? (
                          <img
                            src={item.imageUrl}
                            alt={item.name}
                            className="max-h-full max-w-full object-contain"
                          />
                        ) : (
                          <Box size={20} className="text-slate-300 dark:text-slate-600" />
                        )}
                      </div>

                      {/* Main Info */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-deep-blue dark:text-white truncate text-sm sm:text-base">
                            {item.name}
                          </span>
                          {item.referencia_petitorio && (
                            <span className="shrink-0 font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                              {item.referencia_petitorio}
                            </span>
                          )}
                        </div>

                        {/* Inline Location Pills */}
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          {visibleLocs.length > 0 ? (
                            <>
                              {visibleLocs.map((loc) =>
                                loc.isCart ? (
                                  <span
                                    key={loc.id}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium max-w-full truncate"
                                    style={{
                                      color: loc.color,
                                      backgroundColor: `${loc.color}18`,
                                    }}
                                  >
                                    <MapPin size={12} className="shrink-0" />
                                    <span className="truncate">{loc.name}</span>
                                  </span>
                                ) : (
                                  <span
                                    key={loc.id}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium bg-slate-100 dark:bg-slate-700/80 text-slate-600 dark:text-slate-300 max-w-full truncate"
                                  >
                                    <Warehouse size={12} className="shrink-0" />
                                    <span className="truncate">{loc.name}</span>
                                  </span>
                                )
                              )}
                              {remainingCount > 0 && (
                                <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
                                  +{remainingCount} más
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="text-xs text-slate-400 dark:text-slate-500 italic">
                              Sin ubicación asignada
                            </span>
                          )}
                        </div>
                      </div>

                      <ChevronRight size={18} className="text-slate-300 dark:text-slate-600 shrink-0" />
                    </button>
                  );
                })}
              </div>

              <div className="px-4 py-2 bg-slate-50/90 dark:bg-slate-900/50 border-t border-slate-100 dark:border-slate-700/60 flex items-center justify-between text-xs text-slate-400 dark:text-slate-500">
                <span>
                  {totalMatches > results.length
                    ? `Mostrando ${results.length} de ${totalMatches} materiales`
                    : `${totalMatches} ${totalMatches === 1 ? 'material encontrado' : 'materiales encontrados'}`}
                </span>
                <span className="hidden sm:inline">Pulsa para ver ubicaciones y detalles</span>
              </div>
            </>
          ) : (
            <div className="py-10 px-6 text-center space-y-2">
              <div className="w-12 h-12 mx-auto rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400">
                <Search size={22} />
              </div>
              <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
                No se encontraron materiales para &ldquo;{query}&rdquo;
              </p>
              <p className="text-xs text-slate-400 dark:text-slate-500">
                Prueba con otro nombre, categoría, referencia petitorio o carro.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Material Detail Modal */}
      <Modal
        isOpen={Boolean(selectedMaterial)}
        onClose={() => setSelectedMaterial(null)}
        title="Localización del Material"
        maxWidth="max-w-lg"
      >
        {selectedMaterial && (
          <div className="space-y-5 max-h-[75vh] overflow-y-auto pr-1">
            {/* Material Header Card */}
            <div className="flex items-center gap-4 bg-slate-50 dark:bg-slate-900/60 p-4 rounded-xl border border-slate-100 dark:border-slate-700/70">
              <div className="w-20 h-20 sm:w-24 sm:h-24 bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0 overflow-hidden p-2 shadow-sm">
                {selectedMaterial.item.imageUrl ? (
                  <img
                    src={selectedMaterial.item.imageUrl}
                    alt={selectedMaterial.item.name}
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <Box size={34} className="text-slate-300 dark:text-slate-600" />
                )}
              </div>

              <div className="flex-1 min-w-0 space-y-1.5">
                <h4 className="text-lg sm:text-xl font-bold text-deep-blue dark:text-white leading-snug">
                  {selectedMaterial.item.name}
                </h4>

                <div className="flex flex-wrap items-center gap-2">
                  {hasMeaningfulCategory(selectedMaterial.item.category) && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-clinical-50 dark:bg-clinical-900/30 text-clinical-700 dark:text-clinical-300">
                      <Tag size={11} />
                      {selectedMaterial.item.category}
                    </span>
                  )}

                  {selectedMaterial.item.referencia_petitorio && (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-mono font-semibold bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                      Ref: {selectedMaterial.item.referencia_petitorio}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Cart Locations */}
            {selectedMaterial.cartLocations.length > 0 && (
              <div className="space-y-2.5">
                <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <MapPin size={14} className="text-clinical-600 dark:text-clinical-400" />
                  Ubicación en Carros
                </h5>

                <div className="space-y-2">
                  {selectedMaterial.cartLocations.map((loc) => {
                    const expiryStatus = getItemExpiryStatus(loc.nextExpiryDate);

                    return (
                      <div
                        key={loc.id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 border-l-4 shadow-sm"
                        style={{ borderLeftColor: loc.color }}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                            style={{
                              color: loc.color,
                              backgroundColor: `${loc.color}1A`,
                            }}
                          >
                            <MapPin size={16} />
                          </div>
                          <span className="font-bold text-deep-blue dark:text-white text-sm sm:text-base">
                            {loc.name}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pl-10 sm:pl-0 shrink-0">
                          {loc.stockIdeal > 0 && (
                            <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                              Stock ideal: {loc.stockIdeal}
                            </span>
                          )}

                          {loc.nextExpiryDate && expiryStatus && (
                            <span
                              className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg ${
                                expiryStatus === 'expired'
                                  ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'
                                  : expiryStatus === 'warning'
                                  ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'
                                  : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/25 dark:text-emerald-300'
                              }`}
                            >
                              {expiryStatus === 'expired' || expiryStatus === 'warning' ? (
                                <AlertTriangle size={12} />
                              ) : (
                                <Calendar size={12} />
                              )}
                              {formatExpiryDate(loc.nextExpiryDate)}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Warehouse / Reserve Locations */}
            {selectedMaterial.warehouseLocations.length > 0 && (
              <div className="space-y-2.5">
                <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Warehouse size={14} className="text-slate-500 dark:text-slate-400" />
                  Almacén / Reserva
                </h5>

                <div className="space-y-2">
                  {selectedMaterial.warehouseLocations.map((loc) => (
                    <div
                      key={loc.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3.5 rounded-xl bg-clinical-50/50 dark:bg-clinical-900/10 border border-clinical-100 dark:border-clinical-800/60"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-clinical-100/80 dark:bg-clinical-900/40 text-clinical-700 dark:text-clinical-300 flex items-center justify-center shrink-0">
                          <Warehouse size={16} />
                        </div>
                        <span className="font-bold text-deep-blue dark:text-white text-sm sm:text-base">
                          {loc.name}
                        </span>
                      </div>

                      {loc.stockIdeal > 0 && (
                        <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 w-fit ml-10 sm:ml-0">
                          Stock ideal: {loc.stockIdeal}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* No locations fallback */}
            {selectedMaterial.allLocations.length === 0 && (
              <div className="p-5 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-dashed border-slate-200 dark:border-slate-700 text-center space-y-1">
                <MapPin size={22} className="mx-auto text-slate-400" />
                <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
                  Sin ubicación asignada
                </p>
                <p className="text-xs text-slate-400 dark:text-slate-500">
                  Este material todavía no está vinculado a ningún carro ni almacén.
                </p>
              </div>
            )}

            {/* Related Techniques */}
            {relatedTechniques.length > 0 && (
              <div className="space-y-2.5 pt-1">
                <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Stethoscope size={14} className="text-clinical-600 dark:text-clinical-400" />
                  Técnicas que utilizan este material
                </h5>

                <div className="flex flex-wrap gap-2">
                  {relatedTechniques.map((tech) => (
                    <button
                      key={tech.id}
                      type="button"
                      onClick={() => {
                        setSelectedMaterial(null);
                        onSelectTechnique?.(tech);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs sm:text-sm font-medium bg-white dark:bg-slate-800 text-deep-blue dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:border-clinical-400 dark:hover:border-clinical-500 hover:text-clinical-700 dark:hover:text-clinical-300 transition-all active:scale-95 shadow-sm"
                    >
                      <span>{tech.name}</span>
                      <ChevronRight size={14} className="opacity-60" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="pt-2">
              <Button fullWidth onClick={() => setSelectedMaterial(null)}>
                Cerrar
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
