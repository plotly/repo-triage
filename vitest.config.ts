import { defineConfig } from 'vitest/config';

export default defineConfig({
    plugins: [
        {
            // The build loads messages/*.md as text, so the tests must do the same
            name: 'markdown-as-text',
            transform(code, id) {
                if (id.endsWith('.md')) return { code: `export default ${JSON.stringify(code)};`, map: null };
            }
        }
    ],
    test: {
        include: ['test/**/*.test.ts']
    }
});
