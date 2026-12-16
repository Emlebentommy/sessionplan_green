/**
 * hash — Short, stable, non-cryptographic fingerprints (djb2) for local
 * storage keys: a snapshot plan (the link carries no id) or a link token that
 * should not be stored as it is.
 *
 * Used by: useLiveRun, readOnlyNoticeStore
 */

/** djb2 over the UTF-16 code units, as an unsigned base-36 string. */
export const hashString = (value: string): string => {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) hash = ((hash << 5) + hash + value.charCodeAt(index)) | 0;
  return (hash >>> 0).toString(36);
};
