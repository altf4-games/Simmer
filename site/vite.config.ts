import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { parse } from 'yaml';

/** Turn .yml imports into JSON at build time, so no YAML parser ships to the browser. */
function yamlData(): Plugin {
  return {
    name: 'yaml-data',
    transform(code, id) {
      if (!id.endsWith('.yml')) return null;
      return { code: `export default ${JSON.stringify(parse(code))};`, map: null };
    },
  };
}

export default defineConfig({
  plugins: [react(), yamlData()],
  server: { fs: { allow: ['..'] } },
  build: { target: 'es2022', sourcemap: false },
});
