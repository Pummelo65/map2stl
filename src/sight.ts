// What's in sight, in words. A map can't be spoken; where it is can: how far it's zoomed in,
// which way it faces, and the named places, streets, water and landmarks in view. Said when
// the view settles after the zoom buttons, after a search's flight, and after the keys on the
// map moved it; on demand from the Describe view button (nav.ts). Never during a drag.

// The map's type under another name: here `Map` is JavaScript's own.
import type { Map as MapLibre } from 'maplibre-gl';
import { say } from './announce';
import { distance, pointInRing, type LngLat } from './geo';

// What the page knows and the map's tiles don't: the area fetched for the model.
export interface Local {
  // Its named buildings, bridges, parks and water in the view, most notable first.
  names: (inView: (p: LngLat) => boolean) => string[];
  // The selection: in words, with its outline (null: none).
  selection: () => { text: string; ring: LngLat[] } | null;
}

// How many names are said at most; past this width (a view wider than a town), streets and
// landmarks give way to places; and past this one, "near" a single place says nothing.
const NAMED = 6;
const WIDE_M = 15_000;
// A view this close names its small streets too.
const CLOSE_M = 3000;
const NEAR_M = 30_000;
// How long the keys on the map must be quiet before its view is put in words.
const KEY_PAUSE_MS = 800;
// The interface is English: so are the tiles' names for it, where they have them.
const ENGLISH = (navigator.language || 'en').toLowerCase().startsWith('en');

// Of the map's points of interest (a tile holds a thousand: stops, shops, parking), the kinds
// worth a word; and of amenities, the ones (the search leaves the rest out: search.ts).
const LANDMARKS = new Set(['tourism', 'historic', 'leisure', 'natural', 'man_made', 'building']);
const LANDMARK_AMENITIES = new Set([
  'place_of_worship', 'townhall', 'university', 'college', 'school', 'theatre', 'library', 'hospital',
  'arts_centre', 'marketplace', 'fountain', 'courthouse', 'monastery', 'clock', 'planetarium',
]);
// Streets by class, the big ones first. Paths, rails and ferries aren't streets here.
const STREET_RANK: Record<string, number> = { motorway: 0, trunk: 0, primary: 1, secondary: 2, tertiary: 3, minor: 4, service: 5 };
// Places that say where a view a few kilometres wide is; and what a zoomed-out view holds.
const WHERE = new Set(['city', 'town', 'borough', 'suburb', 'village', 'quarter', 'neighbourhood']);
const BIG = new Set(['country', 'state', 'city', 'town', 'borough', 'island', 'sea', 'ocean']);
const PARKS = new Set(['park', 'garden', 'national_park', 'nature_reserve', 'zoo']);

type Kind = { cls: string; rank: number };
type Seen = Kind & { name: string; km: number };

export function viewInWords(map: MapLibre, local: Local): string {
  const canvas = map.getCanvas();
  const { clientWidth: width, clientHeight: height } = canvas;
  const centre = map.getCenter();
  const here: LngLat = [centre.lng, centre.lat];
  const b = map.getBounds();
  const [west, south, east, north] = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
  const inView = (p: LngLat) => p[0] >= west && p[0] <= east && p[1] >= south && p[1] <= north;
  const side = map.unproject([0, height / 2]);
  const far = map.unproject([width, height / 2]);
  const across = distance([side.lng, side.lat], [far.lng, far.lat]);
  const out = [`About ${length(across)} across, facing ${compass(map.getBearing())}${map.getPitch() > 10 ? ', in a tilted view' : ''}.`];

  // What's named in the tiles loaded for the view (they reach a little past it), and in the
  // view, each once (tiles overlap their neighbours). `keep`: a feature's kind and importance,
  // or null for what isn't worth a word. `english`: places and landmarks take their English
  // name in the English interface; streets and waters keep their own (a street's translation
  // is no street: "Unter den Linden" is known as that, or as nothing).
  const read = (layer: string, keep: (p: Record<string, unknown>) => Kind | null, english = false): Seen[] => {
    const found = new Map<string, Seen>();
    for (const f of map.querySourceFeatures('openmaptiles', { sourceLayer: layer })) {
      const p = (f.properties ?? {}) as Record<string, unknown>;
      // Under `name:en` or `name_en` for cities, `name_int` for countries.
      const name = (ENGLISH && english && (text(p['name:en']) ?? text(p.name_en) ?? text(p.name_int))) || text(p.name);
      const at = spot(f.geometry);
      const kind = name && at && inView(at) ? keep(p) : null;
      if (!name || !at || !kind) continue;
      const id = `${name}|${at[0]},${at[1]}`;
      if (!found.has(id)) found.set(id, { name, ...kind, km: distance(here, at) });
    }
    return [...found.values()];
  };
  const cls = (p: Record<string, unknown>) => String(p.class ?? '');
  const landmark = (p: Record<string, unknown>): Kind | null =>
    LANDMARKS.has(cls(p)) || (cls(p) === 'amenity' && LANDMARK_AMENITIES.has(String(p.subclass ?? ''))) ? { cls: cls(p), rank: 99 } : null;
  const street = (p: Record<string, unknown>): Kind | null => {
    const rank = STREET_RANK[cls(p)];
    return rank !== undefined && p.brunnel !== 'tunnel' ? { cls: cls(p), rank } : null;
  };
  const place = (p: Record<string, unknown>): Kind => ({ cls: cls(p), rank: typeof p.rank === 'number' ? p.rank : 99 });

  const nearest = (list: Seen[]) => [...list].sort((a, b) => a.km - b.km);
  const biggest = (list: Seen[]) => [...list].sort((a, b) => a.rank - b.rank || a.km - b.km);
  // Names not said yet, at most `n`, in the order given.
  const said = new Set<string>();
  const take = (list: { name: string }[], n: number): string[] => {
    const names: string[] = [];
    for (const { name } of list) {
      if (said.has(name)) continue;
      said.add(name);
      names.push(name);
      if (names.length === n) break;
    }
    return names;
  };

  // Where the view is, when it's a part of a town rather than a region: the nearest place of
  // the kind a few streets have a name for.
  const places = read('place', place, true);
  const where = across < NEAR_M ? nearest(places.filter((s) => WHERE.has(s.cls)))[0] : undefined;
  if (where) out.push(`Near ${where.name}.`);

  const inSight =
    across > WIDE_M
      ? take(biggest(places.filter((s) => BIG.has(s.cls))), 5)
      : [
          ...take(local.names(inView).map((name) => ({ name })), 3),
          ...take(nearest(read('poi', landmark, true)), 2),
          ...take(biggest(read('transportation_name', street)), across < CLOSE_M ? 3 : 1),
          ...take(nearest([...read('water_name', place), ...read('park', (p) => (PARKS.has(cls(p)) ? place(p) : null))]), 2),
        ].slice(0, NAMED);
  out.push(inSight.length ? `In sight: ${list(inSight)}.` : 'No named place in sight.');

  const sel = local.selection();
  if (sel) {
    const how = pointInRing(here, sel.ring)
      ? sel.ring.every(inView)
        ? 'fully in view'
        : 'with the view inside it'
      : sel.ring.some(inView)
        ? 'partly in view'
        : 'out of view';
    out.push(`Selection: ${sel.text}, ${how}.`);
  }
  return out.join(' ');
}

// Says the view (`describe`) once it settles after a move that was meant: the zoom buttons and
// a search's flight (expect, as they start), or the keys on the map. A drag or a turn of the
// wheel says nothing, even with the map's canvas focused: there'd be a sentence a second. On
// demand (describe, from the Describe view button), with the words shown too (`shown`).
export function watchView(map: MapLibre, describe: () => string, shown?: (words: string) => void) {
  let flight: number | undefined;
  // The keys the map moves by, pressed on its canvas: their move is meant, until the view
  // settles (or for a moment, if it doesn't move after all).
  let keyed: number | undefined;
  let timer: number | undefined;
  map.getCanvas().addEventListener('keydown', (e) => {
    if (!/^(Arrow(Left|Right|Up|Down)|[+=\-_])$/.test(e.key)) return;
    clearTimeout(keyed);
    keyed = window.setTimeout(() => (keyed = undefined), 2000);
  });
  map.on('moveend', () => {
    // By keys: a press ends one move after another (each is eased over a moment), so the view
    // is said once they've stopped for a while; a button's or a flight's single move, sooner.
    const byKey = keyed !== undefined && flight === undefined;
    const meant = keyed !== undefined || flight !== undefined;
    clearTimeout(flight);
    clearTimeout(keyed);
    flight = keyed = undefined;
    if (!meant) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => say(describe()), byKey ? KEY_PAUSE_MS : 300);
  });
  const now = () => {
    const words = describe();
    say(words);
    shown?.(words);
    return words;
  };
  return {
    describe: now,
    // A move about to start that ends with the view described. Meant for the next time the
    // view settles, for some seconds (then it's forgotten).
    expect: () => {
      clearTimeout(flight);
      clearTimeout(timer);
      flight = window.setTimeout(() => (flight = undefined), 10_000);
    },
    // The view's words aren't to come: those waiting for the keys to be quiet, and a move's
    // still expected. Something the user did in the meantime is said instead (a point of a
    // free shape, the 3D view opening: main.ts), and that shouldn't be talked over.
    hush: () => {
      clearTimeout(timer);
      clearTimeout(flight);
      clearTimeout(keyed);
      flight = keyed = undefined;
    },
  };
}

// Where a feature is taken to be: its point, or a line's or an area's middle vertex.
function spot(g: GeoJSON.Geometry | null): LngLat | null {
  if (!g) return null;
  const path: number[][] | undefined =
    g.type === 'Point'
      ? [g.coordinates]
      : g.type === 'LineString'
        ? g.coordinates
        : g.type === 'MultiLineString'
          ? g.coordinates[0]
          : g.type === 'Polygon'
            ? g.coordinates[0]
            : g.type === 'MultiPolygon'
              ? g.coordinates[0][0]
              : undefined;
  return path ? (path[path.length >> 1] as LngLat) : null;
}

// Numbers in English (the browser's own format may put a dot every three digits).
const length = (m: number) =>
  m < 1000 ? `${Math.round(m / 10) * 10} m` : m < 10_000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 1000).toLocaleString('en')} km`;

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const compass = (bearing: number) => COMPASS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8];

// "a, b and c".
const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]);
