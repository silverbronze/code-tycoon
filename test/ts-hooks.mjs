// Module resolve hook for tests: a relative import without an extension, made from a .ts
// file, resolves to the .ts file next to it (what Vite does for web/src).
export async function resolve(spec, ctx, next) {
  if (/^\.{1,2}\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec) && ctx.parentURL?.endsWith('.ts')) {
    try { return await next(spec + '.ts', ctx); } catch {}
  }
  return next(spec, ctx);
}
