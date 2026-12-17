// Why a city could not be shown, in words (pure): never the request's address, which is what the
// error itself says.
export function cityError(e: { status?: number; body?: any }): string {
  if (!e.status) return 'Code Tycoon does not answer. It may be restarting.';
  if (e.status === 404) return 'Code Tycoon does not know this project. Its folder may have been moved or renamed.';
  const why = typeof e.body?.error === 'string' ? e.body.error.trim() : '';
  return 'The city could not be built: ' + (why || 'error ' + e.status) + '.';
}
