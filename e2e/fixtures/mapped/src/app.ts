// The source of mapped/app.js (minified with a source map). Rebuild with:
// npx esbuild e2e/fixtures/mapped/src/app.ts --bundle --minify --sourcemap --outfile=e2e/fixtures/mapped/app.js
function explode(reason: string): never {
  throw new Error(`mapped failure: ${reason}`);
}

function onBoom(): void {
  explode('button');
}

document.getElementById('boom')!.addEventListener('click', onBoom);

// Pushes the content down after the first paint, so the trace has a layout shift.
setTimeout(() => {
  const banner = document.createElement('div');
  banner.id = 'late-banner';
  banner.style.height = '120px';
  banner.textContent = 'late banner';
  document.body.prepend(banner);
}, 300);
