/** Bucket layout: academy/<kind>s/<yyyy>/<mm>/<uuid><ext>  e.g. academy/videos/2026/12/3f2a….mp4 */
export function mediaKey(kind: string, id: string, ext: string, now = new Date()): string {
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `academy/${kind}s/${now.getUTCFullYear()}/${mm}/${id}${ext}`;
}
