import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { hhDgmRange } from './functions/_lib/hh-dgm.ts';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));

// The dev server stands in for the site's /api/hh-dgm function (functions/api/hh-dgm.ts): a
// byte range of Hamburg's terrain archive (src/official-terrain.ts).
function hhDgm(): Plugin {
  return {
    name: 'hh-dgm',
    configureServer(server) {
      server.middlewares.use('/api/hh-dgm', async (req, res, next) => {
        try {
          const response = await hhDgmRange(new Request(`http://localhost${req.url ?? ''}`), { waitUntil: (work) => void work.catch(() => {}) });
          res.statusCode = response.status;
          response.headers.forEach((value, name) => res.setHeader(name, value));
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

// The dev server appends what the app posts to /__dev-log/<name> to debug/<name>.jsonl
// (src/dev-log.ts): records from real use, to tune the app's estimates.
function devLog(): Plugin {
  return {
    name: 'dev-log',
    configureServer(server) {
      server.middlewares.use('/__dev-log/', (req, res) => {
        const name = (req.url ?? '').replace(/^\//, '');
        if (!/^[a-z0-9-]+$/.test(name)) {
          res.statusCode = 400;
          return res.end();
        }
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          mkdirSync('debug', { recursive: true });
          appendFileSync(`debug/${name}.jsonl`, body.trim() + '\n');
          res.statusCode = 204;
          res.end();
        });
      });
    },
  };
}

export default defineConfig({
  // MapLibre's worker is an ES module that imports a shared chunk.
  worker: { format: 'es' },
  // The app's version, for bug reports.
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [devLog(), hhDgm()],
  build: {
    rolldownOptions: {
      output: {
        // MapLibre (about 1 MB) in a chunk of its own: it changes less often than the app,
        // so browsers keep it cached across releases.
        codeSplitting: { groups: [{ name: 'maplibre', test: /node_modules[\\/]maplibre-gl/ }] },
      },
    },
    // MapLibre (1.06 MB minified, 285 kB gzipped) comes as it is: past the 500 kB default.
    chunkSizeWarningLimit: 1100,
  },
});
