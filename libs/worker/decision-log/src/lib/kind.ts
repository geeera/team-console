import type { OwnerCategory } from '@shared/contracts';
import { categoryOf } from '@shared/owner-grammar';

/**
 * An entry's kind: the strictest of its categories, as `owner_decisions.category` stores it (`categoryOf`: anything
 * but `scope` wins). `null` without one; a member never sees such an entry (fail closed).
 */
export function kindOf(categories: readonly OwnerCategory[]): OwnerCategory | null {
  return categoryOf(categories.map((category) => `owner:${category}`));
}
