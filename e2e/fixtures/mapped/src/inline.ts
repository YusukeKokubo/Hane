// The source of mapped/inline.js (minified with an inline data: URL source map, as the Vite dev server serves modules). Rebuild with:
// npx esbuild e2e/fixtures/mapped/src/inline.ts --bundle --minify --sourcemap=inline --outfile=e2e/fixtures/mapped/inline.js
function onQuiet(): void {
  document.title = 'quiet';
}

document.getElementById('quiet')!.addEventListener('click', onQuiet);
