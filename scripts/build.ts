import { build } from 'esbuild';

const ACTIONS = ['check-pr', 'check-issue', 'stale-issues', 'stale-prs'];

for (const name of ACTIONS) {
    await build({
        entryPoints: [`src/entries/${name}.ts`],
        outfile: `${name}/dist/index.mjs`,
        bundle: true,
        platform: 'node',
        target: 'node24',
        format: 'esm',
        loader: { '.md': 'text' },
        // Some bundled dependencies call `require`, which an ES module does not define
        banner: { js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);" },
        logLevel: 'warning'
    });
    console.log(`Built ${name}/dist/index.mjs`);
}
