import React, { useEffect, useRef } from 'react';
import { createRoot, Root } from 'react-dom/client';
import L from 'leaflet';
import { Feature, FeatureCollection } from 'geojson';
import { calculatePolygonArea, calculatePolygonPerimeter, calculateLineLength, formatArea, formatDistance } from '@/lib/gis';
import { CoordinateMode } from '@/lib/types';
import { getFlatLatLngs, createCustomPinIcon } from '../utils/leafletHelpers';
import { TooltipProvider } from '@/components/ui/tooltip';
import { FeatureActionButtons } from '../components/FeatureActionButtons';
import { useProjectStore } from '../store/useProjectStore';

const LAYER_BATCH_SIZE = 60;

interface UseMapLayerSyncOptions {
  mapInstanceRef: React.RefObject<L.Map | null>;
  geojsonGroupRef: React.RefObject<L.FeatureGroup | null>;
  markerClusterGroupRef: React.RefObject<L.MarkerClusterGroup | null>;
  isMapReady: boolean;
  geoJsonData?: FeatureCollection;
  coordinateMode?: CoordinateMode;
  onGeoJsonChange?: (data: FeatureCollection) => void;
  selectedFeatureId: string | null;
  setSelectedFeatureId: (id: string | null) => void;
  selectedFeatureIdRef: React.MutableRefObject<string | null>;
  zoomToTrigger?: { id: string; time: number } | null;
  onSelectPdfFeature?: (id: string | null) => void;
  onOpenExportModal?: () => void;
  onDeleteFeature?: (id: string) => void;
  onEditFeature?: (id: string) => void;
  updateFocusedMeasurementsForLayer: (layer: any) => void;
  clearFocusedMeasurements: () => void;
  readOnly?: boolean;
}

interface TargetFeature {
  key: string;
  feature: Feature;
  signature: string;
}

function shouldClusterFeature(feature: Feature): boolean {
  const props = (feature.properties || {}) as Record<string, unknown>;
  const geomType = feature.geometry?.type;
  return props.isTemporary === true && (geomType === 'Point' || geomType === 'MultiPoint');
}

function getFeatureKey(feature: Feature | undefined, index: number): string {
  const rawId = (feature?.properties as Record<string, unknown> | null | undefined)?.id;
  if (typeof rawId === 'string' && rawId.length > 0) return rawId;
  if (typeof rawId === 'number') return String(rawId);
  return `__feature_${index}`;
}

function getFeatureSignature(feature: Feature): string {
  const properties = { ...((feature.properties || {}) as Record<string, unknown>) };
  delete properties.latLngs;
  delete properties.geojson;
  return JSON.stringify({ geometry: feature.geometry, properties });
}

function getLayerFeatureId(layer: L.Layer): string | null {
  const anyLayer = layer as any;
  const id = anyLayer._pm_temp_id || anyLayer.feature?.properties?.id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function scheduleNextFrame(callback: () => void): void {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(callback);
    return;
  }
  setTimeout(callback, 16);
}

export function useMapLayerSync({
  mapInstanceRef,
  geojsonGroupRef,
  markerClusterGroupRef,
  isMapReady,
  geoJsonData = { type: 'FeatureCollection', features: [] },
  coordinateMode = 'UTM',
  onGeoJsonChange = () => {},
  selectedFeatureId,
  setSelectedFeatureId,
  selectedFeatureIdRef,
  zoomToTrigger,
  onSelectPdfFeature = () => {},
  onOpenExportModal,
  onDeleteFeature,
  onEditFeature,
  updateFocusedMeasurementsForLayer,
  clearFocusedMeasurements,
  readOnly = false,
}: UseMapLayerSyncOptions) {
  const isInternalUserActionRef = useRef<boolean>(false);
  const syncMapToStateRef = useRef<() => void>(() => {});
  const isInitialFitDoneRef = useRef<boolean>(false);
  const layerRegistryRef = useRef<Map<string, L.Layer>>(new Map());
  const featureSignatureRef = useRef<Map<string, string>>(new Map());
  const renderTokenRef = useRef<number>(0);

  const removeLayerFromMap = (layer: L.Layer) => {
    const group = geojsonGroupRef.current;
    const clusterGroup = markerClusterGroupRef.current;
    if (group && group.hasLayer(layer)) {
      group.removeLayer(layer);
    } else if (clusterGroup && clusterGroup.hasLayer(layer)) {
      clusterGroup.removeLayer(layer);
    }
  };

  const isDrawingActive = (): boolean => {
    const map = mapInstanceRef.current;
    if (!map) return false;
    if (map.getContainer().classList.contains('geoman-drawing')) return true;
    return typeof map.pm?.globalDrawModeEnabled === 'function' && map.pm.globalDrawModeEnabled();
  };

  const syncMapToState = () => {
    if (!geojsonGroupRef.current) return;

    isInternalUserActionRef.current = true;

    const features: Feature[] = [];
    const layers = [
      ...geojsonGroupRef.current.getLayers(),
      ...(markerClusterGroupRef.current?.getLayers() || []),
    ];

    layers.forEach((layer: any) => {
      let geojson: any = null;

      if (typeof layer.toGeoJSON === 'function') {
        try {
          geojson = layer.toGeoJSON();
        } catch (err) {
          console.error('Error translating layer to GeoJSON:', err);
        }
      }

      if (geojson) {
        if (geojson.type === 'FeatureCollection') {
          return;
        }

        geojson.properties = geojson.properties || {};

        if (layer._pm_temp_id) {
          geojson.properties.id = layer._pm_temp_id;
        } else {
          layer._pm_temp_id = typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : Math.random().toString(36).substring(2, 11);
          geojson.properties.id = layer._pm_temp_id;
        }

        if (layer.feature && layer.feature.properties) {
          geojson.properties = {
            ...layer.feature.properties,
            ...geojson.properties,
          };
        }

        features.push(geojson);
      }
    });

    const updatedCollection: FeatureCollection = {
      type: 'FeatureCollection',
      features,
    };

    onGeoJsonChange(updatedCollection);
  };

  useEffect(() => {
    syncMapToStateRef.current = syncMapToState;
  });

  const bindLayerInteractiveListeners = (layer: any, props: any = {}) => {
    if (!layer) return;

    if (!layer._pm_temp_id) {
      layer._pm_temp_id = props.id || (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : Math.random().toString(36).substring(2, 11));
    }

    const buildPopupHtml = () => {
      let currentGeo: any = null;
      if (typeof layer.toGeoJSON === 'function') {
        try {
          currentGeo = layer.toGeoJSON();
        } catch {
          currentGeo = null;
        }
      }

      const featureId = layer._pm_temp_id;
      const name = props.name || layer.feature?.properties?.name || 'Geometri Lahan';
      const desc = props.description || layer.feature?.properties?.description || '';

      let geomTypeBadge = 'POLYGON';
      let bodyHtml = '';

      if (layer instanceof L.Polygon || currentGeo?.geometry?.type === 'Polygon') {
        geomTypeBadge = 'POLYGON';
        let latLngs: [number, number][] = [];
        if (currentGeo?.geometry?.coordinates?.[0]) {
          latLngs = (currentGeo.geometry.coordinates[0] as number[][]).map(([lng, lat]) => [lat, lng] as [number, number]);
        } else {
          const pts = getFlatLatLngs(layer.getLatLngs ? layer.getLatLngs() : []);
          latLngs = pts.map((p) => [p.lat, p.lng] as [number, number]);
        }
        const area = calculatePolygonArea(latLngs);
        const perimeter = calculatePolygonPerimeter(latLngs);
        bodyHtml = `
          <div class="bg-emerald-50/80 p-2 rounded border border-emerald-200 text-xs font-mono space-y-0.5">
            <p class="text-emerald-700 font-extrabold text-xs m-0">Luas: ${formatArea(area)}</p>
            <p class="text-zinc-600 font-medium text-[11px] m-0">Keliling: ${formatDistance(perimeter)}</p>
          </div>
        `;
      } else if (layer instanceof L.Polyline || currentGeo?.geometry?.type === 'LineString') {
        geomTypeBadge = 'POLYLINE';
        let latLngs: [number, number][] = [];
        if (currentGeo?.geometry?.coordinates) {
          latLngs = (currentGeo.geometry.coordinates as number[][]).map(([lng, lat]) => [lat, lng] as [number, number]);
        } else {
          const pts = getFlatLatLngs(layer.getLatLngs ? layer.getLatLngs() : []);
          latLngs = pts.map((p) => [p.lat, p.lng] as [number, number]);
        }
        const length = calculateLineLength(latLngs);
        bodyHtml = `
          <div class="bg-blue-50/80 p-2 rounded border border-blue-200 text-xs font-mono">
            <p class="text-blue-700 font-extrabold text-xs m-0">Panjang: ${formatDistance(length)}</p>
          </div>
        `;
      } else if (layer instanceof L.Marker || currentGeo?.geometry?.type === 'Point') {
        geomTypeBadge = 'MARKER';
        const pt = layer.getLatLng ? layer.getLatLng() : L.latLng(0, 0);
        bodyHtml = `
          <div class="bg-purple-50/80 p-2 rounded border border-purple-200 text-[11px] font-mono space-y-0.5 text-zinc-700">
            <p class="m-0">Lat: ${pt.lat.toFixed(6)}°</p>
            <p class="m-0">Lng: ${pt.lng.toFixed(6)}°</p>
          </div>
        `;
      }

      const isTemp = props.isTemporary || layer.feature?.properties?.isTemporary || layer._pm_temp_id?.startsWith('temp-');
      const badgeText = isTemp ? 'LOCAL TEMP' : geomTypeBadge;
      const badgeStyle = isTemp
        ? 'bg-amber-100 text-amber-800 border-amber-300 font-mono'
        : 'bg-emerald-100 text-emerald-700 border-emerald-300';

      return `
        <div class="p-2.5 text-xs font-sans min-w-52.5 space-y-2">
          <div class="flex items-center justify-between border-b border-zinc-200 pb-1.5 gap-2">
            <p class="font-bold text-zinc-900 text-sm truncate max-w-32.5 m-0">${name}</p>
            <span class="text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded ${badgeStyle} border shrink-0">
              ${badgeText}
            </span>
          </div>
          ${desc ? `<p class="text-[11px] text-zinc-500 italic line-clamp-2 m-0">${desc}</p>` : ''}
          
          ${bodyHtml}

          <div class="pt-2 border-t border-zinc-200 flex items-center justify-end">
            <div id="popup-actions-${featureId}"></div>
          </div>
        </div>
      `;
    };

    let activeRoot: Root | null = null;

    // Popup content is built lazily on open so large GPX imports stay responsive.
    layer.bindPopup(() => buildPopupHtml(), { autoPan: true });

    const safeUnmountRoot = () => {
      if (activeRoot) {
        const rootToUnmount = activeRoot;
        activeRoot = null;
        setTimeout(() => {
          try {
            rootToUnmount.unmount();
          } catch {}
        }, 0);
      }
    };

    layer.on('popupopen', () => {
      if (isDrawingActive()) {
        layer.closePopup();
        return;
      }
      safeUnmountRoot();
      const featureId = layer._pm_temp_id;
      setTimeout(() => {
        const container = document.getElementById(`popup-actions-${featureId}`);
        if (container) {
          let currentGeo: any = null;
          if (typeof layer.toGeoJSON === 'function') {
            try {
              currentGeo = layer.toGeoJSON();
            } catch {
              currentGeo = null;
            }
          }
          const geom = currentGeo?.geometry || layer.feature?.geometry;
          const isTemp = props.isTemporary || layer.feature?.properties?.isTemporary || layer._pm_temp_id?.startsWith('temp-');

          activeRoot = createRoot(container);
          activeRoot.render(
            React.createElement(
              TooltipProvider,
              null,
              React.createElement(FeatureActionButtons, {
                featureId,
                geom,
                coordinateMode,
                isTemporary: isTemp,
                onPromoteTempFeature: (id: string) => {
                  layer.closePopup();
                  useProjectStore.getState().promoteTempFeature(id);
                },
                onSelectPdfFeature: (id: string | null) => onSelectPdfFeature(id),
                onOpenExportModal,
                showZoom: false,
                onEditFeature: (id: string) => {
                  layer.closePopup();
                  onSelectPdfFeature(id);
                  onEditFeature?.(id);
                },
                onDeleteFeature: (id: string) => {
                  layer.closePopup();
                  removeLayerFromMap(layer);
                  const removedId = getLayerFeatureId(layer);
                  if (removedId) {
                    layerRegistryRef.current.delete(removedId);
                    featureSignatureRef.current.delete(removedId);
                  }
                  onDeleteFeature?.(id);
                  syncMapToStateRef.current?.();
                },
                isReadOnly: readOnly,
              })
            )
          );
        }
      }, 0);
    });

    layer.on('popupclose', safeUnmountRoot);
    layer.on('remove', safeUnmountRoot);

    layer.on('click', (e: L.LeafletMouseEvent) => {
      if (isDrawingActive()) {
        layer.closePopup?.();
        return;
      }
      L.DomEvent.stopPropagation(e);
      setSelectedFeatureId(layer._pm_temp_id);
    });

    const handleLayerGeomChange = () => {
      if (layer._pm_temp_id === selectedFeatureIdRef.current) {
        updateFocusedMeasurementsForLayer(layer);
      }
      if (typeof layer.isPopupOpen === 'function' && layer.isPopupOpen()) {
        layer.setPopupContent(buildPopupHtml());
      }
      syncMapToState();
    };

    const handleLayerDragActive = () => {
      if (layer._pm_temp_id === selectedFeatureIdRef.current) {
        updateFocusedMeasurementsForLayer(layer);
      }
    };

    layer.on('pm:edit', handleLayerGeomChange);
    layer.on('pm:drag', handleLayerDragActive);
    layer.on('pm:markerdrag', handleLayerDragActive);
    layer.on('pm:dragend', handleLayerGeomChange);
    layer.on('pm:markerdragend', handleLayerGeomChange);
  };

  const createFeatureLayer = (feature: Feature, key: string): L.Layer | null => {
    let createdLayer: L.Layer | null = null;

    const geojsonLayer = L.geoJSON(feature, {
      style: (feat: any) => {
        const color = feat?.properties?.color || '#3b82f6';
        return {
          color,
          fillColor: color,
          fillOpacity: 0.3,
          weight: 3,
          className: 'map-feature-layer',
        };
      },
      pointToLayer: (feat: any, latlng: L.LatLng) => {
        const color = feat?.properties?.color || '#3b82f6';
        return L.marker(latlng, { icon: createCustomPinIcon(color) });
      },
      onEachFeature: (feat: any, layer: any) => {
        bindLayerInteractiveListeners(layer, { ...(feat.properties || {}), id: key });

        layer.on('pm:edit', () => syncMapToStateRef.current());
        layer.on('pm:dragend', () => syncMapToStateRef.current());
        layer.on('pm:remove', () => {
          removeLayerFromMap(layer);
          layerRegistryRef.current.delete(key);
          featureSignatureRef.current.delete(key);
          syncMapToStateRef.current();
        });
      },
    });

    geojsonLayer.eachLayer((layer: L.Layer) => {
      createdLayer = layer;
    });

    return createdLayer;
  };

  // Sync external geoJsonData to Leaflet map incrementally (diff by feature id)
  useEffect(() => {
    const map = mapInstanceRef.current;
    const group = geojsonGroupRef.current;
    const clusterGroup = markerClusterGroupRef.current;

    if (!isMapReady || !map || !group) return;

    const token = ++renderTokenRef.current;
    const features = geoJsonData?.features ?? [];
    const targetMap = new Map<string, TargetFeature>();

    features.forEach((feature, index) => {
      const key = getFeatureKey(feature, index);
      targetMap.set(key, {
        key,
        feature,
        signature: getFeatureSignature(feature),
      });
    });

    const targetKeys = new Set(targetMap.keys());
    const registry = layerRegistryRef.current;
    const signatures = featureSignatureRef.current;

    const totalLayerCount =
      group.getLayers().length + (clusterGroup?.getLayers().length || 0);

    if (isInternalUserActionRef.current && totalLayerCount === features.length) {
      isInternalUserActionRef.current = false;
      const layerById = new Map<string, L.Layer>();
      const registerLayer = (layer: L.Layer) => {
        const id = getLayerFeatureId(layer);
        if (id) layerById.set(id, layer);
      };
      group.getLayers().forEach(registerLayer);
      clusterGroup?.getLayers().forEach(registerLayer);

      const nextRegistry = new Map<string, L.Layer>();
      const nextSignatures = new Map<string, string>();
      targetMap.forEach((entry) => {
        const layer = layerById.get(entry.key);
        if (layer) nextRegistry.set(entry.key, layer);
        nextSignatures.set(entry.key, entry.signature);
      });
      layerRegistryRef.current = nextRegistry;
      featureSignatureRef.current = nextSignatures;
      return;
    }
    isInternalUserActionRef.current = false;

    // Remove stale layers
    registry.forEach((layer, key) => {
      if (!targetKeys.has(key)) {
        removeLayerFromMap(layer);
        registry.delete(key);
        signatures.delete(key);
      }
    });

    const removeStaleFromContainer = (container: L.FeatureGroup | L.MarkerClusterGroup) => {
      container.getLayers().forEach((layer) => {
        const id = getLayerFeatureId(layer);
        if (id && !targetKeys.has(id)) {
          container.removeLayer(layer);
          registry.delete(id);
          signatures.delete(id);
        }
      });
    };
    removeStaleFromContainer(group);
    if (clusterGroup) removeStaleFromContainer(clusterGroup);

    const entriesToApply: TargetFeature[] = [];

    targetMap.forEach((entry) => {
      const existingLayer = registry.get(entry.key);
      const existingSignature = signatures.get(entry.key);
      if (existingLayer && existingSignature === entry.signature) return;

      if (existingLayer) {
        removeLayerFromMap(existingLayer);
        registry.delete(entry.key);
        signatures.delete(entry.key);
      }
      entriesToApply.push(entry);
    });

    if (entriesToApply.length === 0) {
      return;
    }

    const finishRender = () => {
      if (renderTokenRef.current !== token) return;
      map.invalidateSize();

      if (!isInitialFitDoneRef.current) {
        try {
          const bounds = L.latLngBounds([]);
          if (group.getLayers().length > 0) bounds.extend(group.getBounds());
          if (clusterGroup && clusterGroup.getLayers().length > 0) {
            bounds.extend(clusterGroup.getBounds());
          }
          if (bounds.isValid()) {
            map.fitBounds(bounds, { padding: [60, 60], maxZoom: 16, animate: false });
            isInitialFitDoneRef.current = true;
          }
        } catch (err) {
          console.error('Auto fit bounds error:', err);
        }
      }
    };

    const applyBatch = (start: number) => {
      if (renderTokenRef.current !== token) return;

      const end = Math.min(start + LAYER_BATCH_SIZE, entriesToApply.length);
      for (let i = start; i < end; i++) {
        const entry = entriesToApply[i];
        try {
          const layer = createFeatureLayer(entry.feature, entry.key);
          if (layer) {
            if (clusterGroup && shouldClusterFeature(entry.feature)) {
              clusterGroup.addLayer(layer);
            } else {
              group.addLayer(layer);
            }
            registry.set(entry.key, layer);
            signatures.set(entry.key, entry.signature);
          }
        } catch (err) {
          console.error('L.geoJSON gagal membuat layer:', err);
        }
      }

      if (end < entriesToApply.length) {
        scheduleNextFrame(() => applyBatch(end));
      } else {
        finishRender();
      }
    };

    applyBatch(0);

    return () => {
      renderTokenRef.current++;
    };
  }, [geoJsonData, isMapReady]);

  // Handle zoomToTrigger from sidebar
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !zoomToTrigger) return;

    const clusterGroup = markerClusterGroupRef.current;
    const findLayer = (id: string): any => {
      const registryLayer = layerRegistryRef.current.get(id);
      if (registryLayer) return registryLayer;

      const containers: Array<L.FeatureGroup | L.MarkerClusterGroup> = [
        ...(geojsonGroupRef.current ? [geojsonGroupRef.current] : []),
        ...(clusterGroup ? [clusterGroup] : []),
      ];
      for (const container of containers) {
        for (const layer of container.getLayers()) {
          const anyLayer = layer as any;
          if (
            anyLayer._pm_temp_id === id ||
            anyLayer.feature?.properties?.id === id
          ) {
            return layer;
          }
        }
      }
      return null;
    };

    const targetLayer = findLayer(zoomToTrigger.id);
    if (!targetLayer) return;

    const focusTarget = () => {
      setSelectedFeatureId(zoomToTrigger.id);
      if (typeof targetLayer.getLatLng === 'function' && !(targetLayer instanceof L.Polygon || targetLayer instanceof L.Polyline)) {
        map.flyTo(targetLayer.getLatLng(), 16, { animate: true, duration: 1.2 });
        targetLayer.openPopup?.();
      } else if (typeof targetLayer.getBounds === 'function') {
        const bounds = targetLayer.getBounds();
        if (bounds.isValid()) {
          map.flyToBounds(bounds, { padding: [50, 50], maxZoom: 16, duration: 1.2 });
          targetLayer.openPopup?.();
        }
      }
    };

    if (clusterGroup && clusterGroup.hasLayer(targetLayer) && typeof clusterGroup.zoomToShowLayer === 'function') {
      clusterGroup.zoomToShowLayer(targetLayer, focusTarget);
    } else {
      focusTarget();
    }
  }, [zoomToTrigger]);

  // Update focused segment measurements when selectedFeatureId changes
  useEffect(() => {
    if (!selectedFeatureId) {
      clearFocusedMeasurements();
      return;
    }

    let foundLayer: any = layerRegistryRef.current.get(selectedFeatureId) || null;

    if (!foundLayer) {
      const clusterGroup = markerClusterGroupRef.current;
      const containers: Array<L.FeatureGroup | L.MarkerClusterGroup> = [
        ...(geojsonGroupRef.current ? [geojsonGroupRef.current] : []),
        ...(clusterGroup ? [clusterGroup] : []),
      ];
      for (const container of containers) {
        for (const layer of container.getLayers()) {
          if ((layer as any)._pm_temp_id === selectedFeatureId) {
            foundLayer = layer;
            break;
          }
        }
        if (foundLayer) break;
      }
    }

    if (foundLayer) {
      updateFocusedMeasurementsForLayer(foundLayer);
    } else {
      clearFocusedMeasurements();
    }
  }, [selectedFeatureId, geoJsonData]);

  return {
    syncMapToState,
    bindLayerInteractiveListeners,
  };
}
