// What an ArcGIS feature layer lists over an area: the indexes of the official data are such
// layers, a feature per map sheet or tile holding its address (official-sheets.ts,
// official-terrain.ts).

export interface IndexedFeature {
  attributes: Record<string, any>;
  // Its middle (radians) where asked for, as 3D Tiles content comes.
  at: number[] | null;
}

// The features over a box (degrees): each its asked-for fields (`outFields` of ArcGIS), and
// its middle where `centroids` is on.
export async function indexOver(
  index: string,
  [w, s, e, n]: [number, number, number, number],
  fields: string,
  centroids: boolean,
  signal?: AbortSignal,
): Promise<IndexedFeature[]> {
  const query = new URL(`${index}/query`);
  const ask: Record<string, string> = {
    f: 'json',
    where: '1=1',
    geometry: JSON.stringify({ xmin: w, ymin: s, xmax: e, ymax: n }),
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: fields,
    returnGeometry: 'false',
    returnCentroid: String(centroids),
    outSR: '4326',
  };
  for (const [k, v] of Object.entries(ask)) query.searchParams.set(k, v);
  const res = await fetch(query, { signal });
  if (!res.ok) throw new Error(`the index answered ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(`the index: ${data.error.message ?? 'it refused the question'}`);
  const rad = (d: number) => (d * Math.PI) / 180;
  const features: { attributes?: Record<string, any>; centroid?: { x: number; y: number } }[] = data.features ?? [];
  return features.map((f) => ({ attributes: f.attributes ?? {}, at: f.centroid ? [rad(f.centroid.x), rad(f.centroid.y)] : null }));
}
