// The proposed shape of a merge format, as types. It is the line a
// package for a document format (`@mofu-sync/yjs`) is built against, on
// the server and on a device alike.

/**
 * A column whose changes merge instead of conflicting. What a device
 * sends is what it added, and the server merges that into what it holds.
 * A counter is the simplest of these: merging is adding.
 */
export type Merged<V> = {
  /** The format's name, as a sync definition says it: the same on every platform. */
  format: string
  /**
   * What is held with what arrives. The order in which things arrive must
   * not matter, nor must the same thing arriving twice.
   */
  merge(held: V, arriving: V): V
  /** What `current` has that `confirmed` has not. Left out, the whole is sent. */
  diff?(current: V, confirmed: V): V
}

/**
 * A merge format as a column strategy: what `yjs()` gives. A sync
 * definition takes it for a column (`columnStrategies: { notes: yjs() }`), and a
 * client is given it as the library for the format.
 */
export type Payload<V> = Merged<V> & { readonly representation: 'payload' }

/** A column strategy from a format of the app's own. Each client must be given the same format. */
export declare function custom<V>(format: Merged<V>): Payload<V>
