import type { BlockType } from '@/types/workshop';

/**
 * Option values of the two category pickers (card menu and details dialog).
 * Category ids are arbitrary non-empty strings, so a category option carries
 * a prefix: no id can ever collide with the value of „Keine Kategorie“.
 * Radix Select also forbids the empty string as an item value.
 */
export const NO_CATEGORY_OPTION = 'none';
const CATEGORY_OPTION_PREFIX = 'category:';

/** The option value for a category, or for „Keine Kategorie“ (`null`). */
export const categoryOptionValue = (type: Pick<BlockType, 'id'> | null): string =>
  type ? CATEGORY_OPTION_PREFIX + type.id : NO_CATEGORY_OPTION;

/** The category id an option value stands for; `null` for „Keine Kategorie“ and unknown values. */
export const categoryIdOfOption = (value: string): string | null =>
  value.startsWith(CATEGORY_OPTION_PREFIX) && value.length > CATEGORY_OPTION_PREFIX.length
    ? value.slice(CATEGORY_OPTION_PREFIX.length)
    : null;
