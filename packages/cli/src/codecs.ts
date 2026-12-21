import type { ColumnIR } from '@mofu-sync/definition/schema'
import { kotlinCodec, logicalType } from './domains.ts'

const types = {
  text: ['string', 'String', 'String', 'String'],
  integer: ['number', 'Int64', 'Long', 'i64'],
  real: ['number', 'Double', 'Double', 'f64'],
  boolean: ['boolean', 'Bool', 'Boolean', 'bool'],
  bytes: ['Uint8Array', 'Data', 'ByteArray', 'Vec<u8>'],
  counter: ['number', 'Int64', 'Long', 'i64'],
  set: ['Element[]', 'MofuSet', 'List<MofuElement>', 'Vec<mofu_sync::Element>'],
  map: ['Record<string, Scalar>', 'MofuMap', 'Map<String, MofuScalar>', 'std::collections::BTreeMap<String, mofu_sync::Scalar>'],
  attachment: ['Attachment', 'MofuAttachment', 'MofuAttachment', 'mofu_sync::Attachment'],
} as const
export function type(c: ColumnIR, n: 0 | 1 | 2 | 3) {
  const e = c.extension
  const name = c.logical
    ? logicalType(c.logical, n)
    : e
      ? (n === 3 ? e.rust.replaceAll('-', '_') + '::' : '') + e.type
      : types[c.kind][n]
  return !c.nullable ? name : n === 3 ? 'Option<' + name + '>' : name + (n === 0 ? ' | null' : '?')
}

export const codec = (c: ColumnIR) =>
    (c.logical ? kotlinCodec(c.logical) : c.extension ? c.extension.type + '.codec' : 'Codecs.' + c.kind) +
    (c.nullable ? '.nullable()' : '')
