import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

const rootDir = process.cwd();
const pkgPath = path.join(rootDir, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

// Bundle sanitize-html (whose CJS entry requires ESM-only htmlparser2@12+) into api/index.mjs
// so Node 20 / serverless runtimes without require(esm) never crash with ERR_REQUIRE_ESM.
const externalPackages = new Set([
  ...Object.keys(pkg.dependencies ?? {}).filter((name) => name !== 'sanitize-html'),
  ...Object.keys(pkg.devDependencies ?? {}),
]);

const nodeBuiltins = new Set(builtinModules);

await build({
  entryPoints: [path.join(rootDir, 'src/server/vercelHandler.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.join(rootDir, 'api/index.mjs'),
  banner: {
    js: [
      'import { createRequire as __fnCreateRequire } from "node:module";',
      'const require = __fnCreateRequire(import.meta.url);',
    ].join('\n'),
  },
  plugins: [
    {
      name: 'externalize-server-dependencies',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
          if (args.path.startsWith('node:') || nodeBuiltins.has(args.path)) {
            return { path: args.path, external: true };
          }
          const packageName = args.path.startsWith('@')
            ? args.path.split('/').slice(0, 2).join('/')
            : args.path.split('/')[0];
          if (externalPackages.has(packageName)) {
            return { path: args.path, external: true };
          }
          return null;
        });
      },
    },
  ],
});
