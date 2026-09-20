/**
 * Element lookup that states what it assumes.
 *
 * The client program looks up ~64 elements by id. Written as bare
 * `getElementById` calls, every one is `HTMLElement | null`, so under
 * strictNullChecks each use needs a guard for a case that cannot happen: the
 * markup and the program ship together in the same build, and
 * test/live-page-syntax.test.js fails if the program references an id the markup
 * does not define.
 *
 * `mustFind` encodes that. It throws if an element really is absent, which turns
 * a silently half-wired page into one loud failure naming the missing id -
 * far easier to diagnose on a phone than controls that quietly do nothing.
 *
 * `findOptional` is for elements that are genuinely conditional, where absence
 * is expected and the caller handles it.
 */

/** An element the markup is required to define. Throws when it is missing. */
export function mustFind<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(
      `live: required element #${id} is missing from the page. ` +
        `The markup and the client bundle are out of sync.`
    );
  }
  return el as T;
}

/** An element that may legitimately be absent. */
export function findOptional<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}
