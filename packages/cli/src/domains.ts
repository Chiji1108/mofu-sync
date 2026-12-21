import type { Logical, TableIR } from '@mofu-sync/definition/schema'
import { builtins, distinct, kt, member, pascal, q, sw, symbol, upper } from './names.ts'

const temporal = {
  date: ['DateOnly', 'MofuDate', 'java.time.LocalDate', 'mofu_sync::DateOnly'],
  time: ['TimeOnly', 'MofuTime', 'java.time.LocalTime', 'mofu_sync::TimeOnly'],
  instant: ['Instant', 'Date', 'java.time.Instant', 'mofu_sync::Instant'],
} as const

type Domain = Extract<Logical, { type: 'id' | 'enum' }>

export function domains(tables: TableIR[]) {
  const all = new Map<string, Domain>()
  for (const table of tables)
    for (const { logical } of table.columns) {
      if (!logical || !('name' in logical)) continue
      all.set(logical.name, logical.type === 'ref' ? { type: 'id', name: logical.name } : logical)
    }
  return [...all.values()]
}

export function logicalType(logical: Logical, n: 0 | 1 | 2 | 3) {
  return 'name' in logical ? (n === 3 ? 'super::' : '') + logical.name : temporal[logical.type][n]
}

export function kotlinCodec(logical: Logical) {
  if ('name' in logical) return logical.name + '.codec'
  return 'Codecs.' + ({ date: 'dateOnly', time: 'timeOnly', instant: 'instant' } as const)[logical.type]
}

export function logicalImports(tables: TableIR[]) {
  const imports = new Set<string>()
  for (const table of tables)
    for (const { logical } of table.columns) {
      if (!logical) continue
      if (logical.type === 'id' || logical.type === 'ref') imports.add('ids')
      if (!('name' in logical)) imports.add('type ' + logicalType(logical, 0))
    }
  return [...imports]
}

export function enumCase(v: string, lang: 'swift' | 'kt' | 'rust') {
  if (lang === 'kt') return upper(v)
  if (lang === 'rust') return symbol(pascal(v))
  const name = member(v)
  return ['rawValue', 'sqlValue', 'description', 'hashValue'].includes(name) ? name + '_' : name
}

export function checkDomains(tables: TableIR[]) {
  const names: string[] = []
  for (const d of domains(tables)) {
    if (builtins.has(d.name)) throw new Error('Logical type ' + d.name + ' is reserved. Use a domain name such as ShiftKind.')
    names.push(d.name)
    if (d.type === 'id') names.push(d.name + 'Tag')
    else
      for (const language of ['kt', 'swift', 'rust'] as const)
        distinct(
          d.values.map((v) => enumCase(v, language)),
          d.name,
        )
  }
  return names
}

export function tsDomains(tables: TableIR[]) {
  return domains(tables).flatMap((d) => {
    const name = d.name
    if (d.type === 'id') return ['', `export const ${name} = ids(${q(name)})`, `export type ${name} = ReturnType<typeof ${name}>`]
    return [
      '',
      `export const ${name} = { ${d.values.map((v) => q(v) + ': ' + q(v)).join(', ')} } as const`,
      `export type ${name} = keyof typeof ${name}`,
    ]
  })
}
export function swiftDomains(tables: TableIR[]) {
  return domains(tables).flatMap((d) => {
    const name = d.name
    if (d.type === 'id') return ['', `public enum ${name}Tag {}`, `public typealias ${name} = MofuID<${name}Tag>`]
    return ['', `public enum ${name}: String, MofuEnum {`, ...d.values.map((v) => `  case ${enumCase(v, 'swift')} = ${sw(v)}`), '}']
  })
}
export function kotlinDomains(tables: TableIR[]) {
  return domains(tables).flatMap((d) => {
    const name = d.name
    if (d.type === 'id')
      return [
        '',
        '@JvmInline',
        `value class ${name}(val rawValue: String) {`,
        "    init { require(rawValue.isNotEmpty() && '\\u0000' !in rawValue && rawValue.encodeToByteArray(throwOnInvalidSequence = true).isNotEmpty()) }",
        '    companion object {',
        `        val codec = Codec<${name}>({ it.rawValue }, { ${name}(it as String) })`,
        `        fun random() = ${name}(java.util.UUID.randomUUID().toString())`,
        '    }',
        '}',
      ]
    return [
      '',
      `enum class ${name}(val rawValue: String) {`,
      '    ' + d.values.map((v) => enumCase(v, 'kt') + '(' + kt(v) + ')').join(',\n    ') + ';',
      '    companion object {',
      `        val codec = Codec<${name}>({ it.rawValue }, { raw -> entries.first { it.rawValue == raw } })`,
      '    }',
      '}',
    ]
  })
}
export function rustDomains(tables: TableIR[]) {
  return domains(tables).flatMap((d) => {
    const name = d.name
    if (d.type === 'id')
      return [
        '',
        '#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]',
        `pub struct ${name}(String);`,
        `impl ${name} {`,
        '    pub fn new(value: impl Into<String>) -> mofu_sync::Result<Self> {',
        '        let value = value.into();',
        `        if value.is_empty() || value.contains('\\0') { return Err(mofu_sync::Error::Value("invalid ${name}".into())); }`,
        '        Ok(Self(value))',
        '    }',
        '    pub fn random() -> Self { Self(mofu_sync::new_id()) }',
        '    pub fn as_str(&self) -> &str { &self.0 }',
        '}',
        `impl mofu_sync::Id for ${name} { fn as_str(&self) -> &str { &self.0 } }`,
        `impl mofu_sync::ValueCodec for ${name} {`,
        '    fn decode(value: &mofu_sync::SqlValue) -> mofu_sync::Result<Self> {',
        '        Self::new(<String as mofu_sync::ValueCodec>::decode(value)?)',
        '    }',
        '    fn sql_value(&self) -> mofu_sync::Result<mofu_sync::SqlValue> {',
        '        Ok(mofu_sync::SqlValue::Text(self.0.clone()))',
        '    }',
        '}',
      ]
    return [
      '',
      '#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]',
      `pub enum ${name} { ${d.values.map((v) => enumCase(v, 'rust')).join(', ')} }`,
      `impl mofu_sync::ValueCodec for ${name} {`,
      '    fn decode(value: &mofu_sync::SqlValue) -> mofu_sync::Result<Self> {',
      '        match <String as mofu_sync::ValueCodec>::decode(value)?.as_str() {',
      ...d.values.map((v) => `            ${sw(v)} => Ok(Self::${enumCase(v, 'rust')}),`),
      `            _ => Err(mofu_sync::Error::Value("invalid ${name}".into())),`,
      '        }',
      '    }',
      '    fn sql_value(&self) -> mofu_sync::Result<mofu_sync::SqlValue> {',
      '        Ok(mofu_sync::SqlValue::Text(match self {',
      ...d.values.map((v) => `            Self::${enumCase(v, 'rust')} => ${sw(v)},`),
      '        }.into()))',
      '    }',
      '}',
    ]
  })
}
