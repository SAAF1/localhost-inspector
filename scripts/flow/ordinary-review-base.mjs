// Preserve the app's deployment path while pointing emitted production assets
// at the temporary server for this particular ordinary review.
export function localReviewAssetBase(base) {
  if (typeof base === 'string' && /^(?:https?:)?\/\//i.test(base)) {
    return new URL(base, 'http://localhost').pathname
  }
  return base
}
