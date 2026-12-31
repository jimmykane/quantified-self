import mapboxgl from 'mapbox-gl/dist/esm/mapbox-gl.js';
import { runWhenStyleReady } from './mapbox-style-ready.utils';

const fixture = document.querySelector<HTMLElement>('app-mapbox-style-ready-browser');

if (!fixture) throw new Error('Mapbox browser fixture is missing');

Object.assign(fixture.style, { display: 'block', width: '640px', height: '420px' });

mapboxgl.workerUrl = new URL('assets/mapbox-gl/esm/worker.js', document.baseURI).toString();

const map = new mapboxgl.Map({
  container: fixture,
  testMode: true,
  center: [0, 0],
  zoom: 3,
  style: {
    version: 8,
    sources: {
      track: {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: [[-10, 0], [10, 0]] },
        },
      },
    },
    layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#ffffff' } }],
  },
});

map.on('error', event => { throw event.error; });

map.once('idle', () => {
  const pixels = new Uint8Array(8 * 8 * 4).fill(255);
  map.addImage('track-marker', { width: 8, height: 8, data: pixels });
  runWhenStyleReady(map, () => {
    map.addLayer({
      id: 'track-arrows',
      type: 'symbol',
      source: 'track',
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 20,
        'icon-image': 'track-marker',
        'icon-allow-overlap': true,
      },
    });
    fixture.dataset['layerAdded'] = 'true';
  }, { events: ['styledata'], runImmediately: false });
  // Mapbox emits styledata from inside its next render frame after recalculating the existing layers.
  map.setPaintProperty('background', 'background-color', '#333333');
  map.on('idle', () => {
    if (!map.getLayer('track-arrows')) return;
    fixture.dataset['renderedSymbols'] = String(map.queryRenderedFeatures({ layers: ['track-arrows'] }).length);
    fixture.dataset['styleReady'] = String(map.isStyleLoaded());
  });
});
