// Count D1 statements executed (including those run by Better Auth). A
// batch counts each of its statements instead of one network round trip.
export function instrument<T extends D1Database | D1PreparedStatement | D1DatabaseSession>(
  target: T,
  count: (n: number) => void,
): T {
  return new Proxy(target, {
    get(current, key) {
      const prop = Reflect.get(current, key, current)
      if (typeof prop !== 'function' || key === 'constructor') return prop
      return (...args: unknown[]) => {
        if (['bind', 'prepare', 'withSession'].includes(String(key))) return instrument(prop.apply(current, args), count)
        if (['first', 'run', 'all', 'raw', 'exec'].includes(String(key))) count(1)
        if (key === 'batch') count((args[0] as unknown[]).length)
        return prop.apply(current, args)
      }
    },
  })
}
