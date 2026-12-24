/** Session-scoped in-memory Shorts candidates with stale-write protection. */
export class ShortsHomeCache<T> {
  private items: T[] = [];
  private generation = 0;

  set(items: readonly T[], expectedGeneration = this.generation) {
    if (expectedGeneration !== this.generation) return false;
    this.items = [...items];
    return true;
  }

  get() {
    return [...this.items];
  }

  getGeneration() {
    return this.generation;
  }

  clear() {
    this.generation += 1;
    this.items = [];
    return this.generation;
  }
}
