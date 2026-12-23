import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, type Plugin } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Puts the script and styles inside `index.html`, so the page is one file
 * that any host (a sandboxed frame included) can serve. Works on the written
 * files: Vite is still filling in placeholders while the bundle is generated. */
function oneFile(): Plugin {
	return {
		name: 'one-file',
		enforce: 'post',
		writeBundle({ dir }, bundle) {
			if (!dir) return;
			const page = join(dir, 'index.html');
			let html = readFileSync(page, 'utf8');
			for (const name of Object.keys(bundle)) {
				const path = join(dir, name);
				if (name.endsWith('.js')) {
					const code = readFileSync(path, 'utf8')
						.replace(/<\/script/gi, '<\\/script')
						.replace(/<!--/g, '<\\!--');
					html = html
						.replace(/<script type="module"[^>]*><\/script>/, '')
						.replace('</body>', () => `<script type="module">${code}</script>\n</body>`);
				} else if (name.endsWith('.css')) {
					const css = readFileSync(path, 'utf8');
					html = html.replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`);
				} else continue;
				rmSync(path);
			}
			writeFileSync(page, html);
		}
	};
}

export default defineConfig({
	root: here('.'),
	base: './',
	publicDir: false,
	plugins: [svelte({ configFile: false, compilerOptions: { runes: true } }), oneFile()],
	resolve: { alias: { $lib: here('../src/lib'), '$app/environment': here('./environment.ts') } },
	build: {
		outDir: here('./dist'),
		emptyOutDir: true,
		assetsInlineLimit: 10_000_000,
		rolldownOptions: { output: { codeSplitting: false } }
	}
});
