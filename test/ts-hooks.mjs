// Module resolve hook for tests: a relative import without an extension, made from a .ts
// file, resolves to the .ts file next to it (what Vite does for web/src).
// A stylesheet import is an empty module.
export async function resolve(spec, ctx, next) {
  if (spec.endsWith('.css')) return { url: 'data:text/javascript,', shortCircuit: true };
  if (/^\.{1,2}\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec) && ctx.parentURL?.endsWith('.ts')) {
    try { return await next(spec + '.ts', ctx); } catch {}
  }
  return next(spec, ctx);
}
