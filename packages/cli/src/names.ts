export const q = (s: unknown) => JSON.stringify(s)
// Encode the original characters once. Rewriting JSON escape sequences
// also rewrites literal backslashes in SQL, such as a path containing \u1234.
function literal(s: string, kotlin: boolean) {
  const encoded = s.replace(/["\\$\p{Cc}\u2028\u2029]/gu, (ch) => {
    if (ch === '$') return kotlin ? '\\$' : ch
    if (ch === '\\' || ch === '"' || ch === '\n' || ch === '\r' || ch === '\t') return q(ch).slice(1, -1)
    const code = ch.charCodeAt(0).toString(16)
    return kotlin ? '\\u' + code.padStart(4, '0') : '\\u{' + code + '}'
  })
  return '"' + encoded + '"'
}
export const kt = (s: string) => literal(s, true)
// Swift and Rust both use braced Unicode scalars.
export const sw = (s: string) => literal(s, false)
export const words = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9_]/gu, (c) => '_u' + c.codePointAt(0)!.toString(16) + '_')
    .split(/_+/)
    .filter(Boolean)
export const safe = (s: string) => (/^[A-Za-z]/.test(s) ? s : 'x' + s)
export const snake = (s: string) => safe(words(s).join('_').toLowerCase())
export const upper = (s: string) => snake(s).toUpperCase()
export const pascal = (s: string) =>
  safe(
    words(s)
      .map((w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase())
      .join(''),
  )
export const camel = (s: string) => pascal(s).replace(/^./, (c) => c.toLowerCase())
export const builtins = new Set(
  (
    'Self Any AnyObject Never Unit Int Set String Data Date Instant TimeOnly DateOnly Int64 Double Bool Boolean Long ByteArray List Map ' +
    'MofuDate MofuTime MofuID MofuEnum MofuRecord MofuTable MofuKey MofuColumn MofuActor MofuScope MofuSchema MofuRow MofuDatabase MofuClient MofuReference MofuFamily MofuMany MofuFamilies MofuFamilyFirst MofuFamilyRows MofuChildSet MofuPlanStep MofuQueryProfile MofuQueryTrace MofuJoined MofuJoinedRows MofuJoinedFirst MofuInserts MofuScopes MofuSelectable MofuExpression MofuPair MofuTriple MofuProjection MofuProjectionFirst MofuProjectedRows MofuSelection MofuFilter MofuValue MofuRequest MofuTransaction MofuReader MofuPage MofuRows MofuActor MofuOrder MofuUpload MofuError MofuFieldRule MofuMutation MofuScopedMutation MofuInput MofuValidationIssue MofuValidationException MofuValidationError JSONValue MofuRecordStatus MofuRelated MofuIDTag ' +
    'Queries Codec Codecs SQLValue Bundle OpenOptions Uint8Array Record Element Scalar Attachment MofuSet MofuMap MofuElement MofuScalar MofuAttachment ' +
    'Option None Some Ok Err Send Sync Result Clone Debug Eq PartialEq Ord PartialOrd Hash ValueCodec Row ReturnType'
  ).split(' '),
)

// An imported table called "data" must not hide Foundation.Data in the
// same file. Only the generated type changes. SQL keeps the original name.
export function modelType(name: string) {
  const type = pascal(name)
  return builtins.has(type) ? type + 'Table' : type
}

export const reserved = new Set(
  (
    'Self abstract actorOfTable and arguments as associatedtype async await become bind box break by case ' +
    'catch class column columnsOfTable companion const constructor continue copy crate debugger decode ' +
    'default defer deinit delete do dyn else encode enum equals eval export extension extern fallthrough fieldRules ' +
    'false fileprivate final finally fn for fun func function gen get guard hashCode if impl implements ' +
    'import in init inout instanceof interface internal is keyOfTable let loop macro match mod mofuTable ' +
    'mofuValues move mut nameOfTable new nil not null object open operator or override package precedencegroup ' +
    'priv private protected protocol prototype pub public query read ref repeat rethrows return row self ' +
    'set static struct super switch table then this throw throws toString trait true try type typeOf typealias ' +
    'typeof unsafe unsized use val valueOf var virtual void when where while with write yield'
  ).split(' '),
)
export const symbol = (s: string) => (reserved.has(s) ? s + '_' : s)
export const member = (s: string) => symbol(camel(s))
export function rustActor(name: string) {
  const constant = upper(name)
  return constant === 'SCHEMA' ? 'SCHEMA_' : constant
}
export const rustMember = (s: string) => symbol(snake(s))
export const top = (s: string) =>
  [
    'schema',
    'open',
    'tables',
    'bundle',
    'defineTable',
    'searchable',
    'openDatabase',
    'actors',
    'serverTable',
    'ids',
    'queries',
    'mofuSql',
    'reference',
    'relations',
  ].includes(member(s))
    ? member(s) + '_'
    : member(s)
export const distinct = (keys: string[], where: string) => {
  if (new Set(keys).size !== keys.length) throw new Error('Generated identifiers collide in ' + where + '. Use distinct names.')
}

const methods = new Set(
  'actor scope sql request profile delivery watchDelivery syncPending readRequest snapshot query definitions tracking stop closing shutdown closed open tables db from find byKey insert insertMany upsert upsertMany writing writeRows observe observeRows reads fetch watch onFailedChange transaction atomic close sync hold write execute read file status clear failures key remove init shared changes access notify run projection'.split(
    ' ',
  ),
)
export function scopeMethod(name: string) {
  const key = top(name)
  return methods.has(key) ? key + 'Scope' : key
}
