import { kotlinRowEnd, swiftEquality } from './equality.ts'
import { codec, type as languageType } from './codecs.ts'
import { kt, member, modelType, q, rustMember, sw, top } from './names.ts'
import type { QueryIR, SqlField, SqlParameter } from './sql.ts'

function inputType(parameter: SqlParameter, language: 0 | 1 | 2 | 3) {
  const t = languageType(parameter.type, language)
  return parameter.list ? [`readonly ${t}[]`, `[${t}]`, `List<${t}>`, `&[${t}]`][language] : t
}
function argumentsOf(plan: QueryIR) {
  return plan.bindings.filter(key => key !== '__mofu_actor').map(key => plan.parameters.find(p => p.name === key)!)
}
// Reads inject CTEs before user arguments. On an UPDATE the owner
// placeholder comes after SET, which may itself contain parameters.
const ownerPosition = (plan: QueryIR) => plan.bindings.indexOf('__mofu_actor')
const actors = (plan: QueryIR) => plan.bindings.filter(b => b === '__mofu_actor').length
const tsCodec = (field: SqlField) => field.table
  ? top(field.table) + '.c[' + q(field.type.name) + ']'
  : 'mofuSql.' + field.type.kind

export function typescriptSQL(plans: QueryIR[], definition: (actor: string) => string) {
  if (!plans.length) return []
  return [
    '',
    'export const queries = {',
    ...plans.flatMap(plan => {
      const input = plan.parameters.length ? '{ ' + plan.parameters.map(p => q(p.name) + ': ' + inputType(p, 0)).join('; ') + ' }' : 'void'
      const args = argumentsOf(plan).map(p => (p.list ? 'mofuSql.bindList(' : 'mofuSql.bind(') +
        tsCodec(p) + ', _input[' + q(p.name) + ']' + (p.list ? '' : ', ' + p.type.nullable) + ')')
      const factory = plan.actor
        ? (plan.write ? 'scopedMutation(' : 'scoped(') + definition(plan.actor) + ', ' + (plan.write ? ownerPosition(plan) : actors(plan)) + ', '
        : plan.write ? 'mutation(' : 'query('
      return [
        '  ' + top(plan.name) + ': mofuSql.' + factory + '{',
        '    sql: ' + q(plan.sql) + ',',
        ...(!plan.write ? ['    tables: ' + q(plan.reads) + ','] : []),
        '    bind: (' + (plan.parameters.length ? '_input' : '_') + ': ' + input + ') => [' + args.join(', ') + '],',
        ...(plan.result.length ? [
          plan.write ? '    result: _rows => _rows.map(row => ({' : '    row: row => ({',
          ...plan.result.map(p =>
            '      ' + q(p.name) + ': mofuSql.decode(' + tsCodec(p) + ', row[' + q(p.name) + '], ' + p.type.nullable + '),'),
          plan.write ? '    })),' : '    }),',
        ] : ['    result: () => undefined,']),
        '  }),',
      ]
    }),
    '}',
  ]
}

export function swiftSQL(plans: QueryIR[]) {
  if (!plans.length) return []
  return [
    '',
    'public enum Queries {',
    ...plans.flatMap(plan => {
      const result = plan.result.length ? '[Row]' : 'Void'
      const args = argumentsOf(plan).map(p => p.list ? 'SQLValue.list(self.' + member(p.name) + ')' :
        'self.' + member(p.name) + '.sqlValue()')
      const input = sw(plan.sql) + ', [' + args.join(', ') + ']'
      const call = !plan.write
        ? 'reader.querySQL(' + input + ', actor: ' + (plan.actor ? sw(plan.actor) : 'nil') + ', bindings: ' + actors(plan) + ', tables: [' + plan.reads.map(sw).join(', ') + '])'
        : plan.actor ? 'transaction.actorSQL(' + input + ', actor: ' + sw(plan.actor) + ', at: ' + ownerPosition(plan) + ')'
        : 'transaction.databaseSQL(' + input + ')'
      return [
        '  public struct ' + modelType(plan.name) + ': ' + (!plan.write ? 'MofuRequest' : plan.actor ? 'MofuScopedMutation' : 'MofuMutation') + ' {',
        ...(plan.result.length ? [
          '    public struct Row: Equatable, Sendable {',
          ...plan.result.map(p => '      public let ' + member(p.name) + ': ' + languageType(p.type, 1)),
          ...swiftEquality(plan.result, '      '),
          '    }',
        ] : []),
        ...plan.parameters.map(p => '    public let ' + member(p.name) + ': ' + inputType(p, 1)),
        '    public init(' + plan.parameters.map(p => member(p.name) + ': ' + inputType(p, 1)).join(', ') + ') {',
        ...plan.parameters.map(p => '      self.' + member(p.name) + ' = ' + member(p.name)),
        '    }',
        ...(!plan.write ? swiftEquality(plan.parameters, '    ') : []),
        '    public func ' + (plan.write ? 'execute(_ transaction: MofuTransaction)' : 'fetch(_ reader: MofuReader)') +
          ' throws -> ' + result + ' {',
        ...(plan.result.length ? [
          '      try ' + call + '.map { row in',
          '        Row(',
          plan.result.map((p, i) => '          ' + member(p.name) + ': try row.decode(' + i + ')').join(',\n'),
          '        )',
          '      }',
        ] : ['      _ = try ' + call]),
        '    }',
        '  }',
      ]
    }),
    '}',
  ]
}

export function kotlinSQL(plans: QueryIR[]) {
  if (!plans.length) return []
  return [
    '',
    'object Queries {',
    ...plans.flatMap(plan => {
      const row = modelType(plan.name) + 'Row'
      const result = plan.result.length ? 'List<' + row + '>' : 'Unit'
      const args = argumentsOf(plan).map(p => {
        const copy = p.type.kind === 'bytes' ? (p.type.nullable ? '?.copyOf()' : '.copyOf()') : ''
        return codec(p.type) + (p.list ? '.bindList(' : '.toSql(') + member(p.name) + copy + ')'
      })
      const params = plan.parameters.map(p => member(p.name) + ': ' + inputType(p, 2))
      // JVM constant-pool strings cannot exceed 65,535 bytes.
      const sql = plan.sql.length < 8000 ? kt(plan.sql) :
        'listOf(' + plan.sql.match(/.{1,8000}/gsu)!.map(kt).join(', ') + ').joinToString("")'
      const input = sql + ', ' + (args.length ? '_args' : 'emptyList()')
      const call = !plan.write
        ? 'querySQL(' + input + ', ' + (plan.actor ? kt(plan.actor) : 'null') + ', ' + actors(plan) + ', listOf(' + plan.reads.map(kt).join(', ') + '))'
        : plan.actor ? 'actorSQL(' + input + ', ' + kt(plan.actor) + ', ' + ownerPosition(plan) + ')'
        : 'databaseSQL(' + input + ')'
      return [
        ...(plan.result.length ? [
          '    data class ' + row + '(',
          ...plan.result.map(p => '        val ' + member(p.name) + ': ' + languageType(p.type, 2) + ','),
          ...kotlinRowEnd(row, plan.result, '    '),
        ] : []),
        '    fun ' + member(plan.name) + '(' + params.join(', ') + '): ' +
          (plan.write ? 'MofuTransaction.() -> ' + result : 'MofuRequest<' + result + '>') + ' {',
        // Capture encoded parameters before entering the receiver lambda.
        // This also freezes a caller's mutable list at construction time.
        ...(args.length ? ['        val _args = listOf<Any?>(' + args.join(', ') + ')'] : []),
        '        return {',
        ...(plan.result.length ? [
          '            ' + call + '.map { row ->',
          '                ' + row + '(',
          ...plan.result.map((p, i) => '                    ' + codec(p.type) + '.fromSql(row.values[' + i + ']),'),
          '                )',
          '            }',
        ] : ['            ' + call]),
        '        }',
        '    }',
      ]
    }),
    '}',
  ]
}

export function rustSQL(plans: QueryIR[]) {
  if (!plans.length) return []
  return [
    '',
    'pub mod queries {',
    '    use mofu_sync::{Result, SqlValue' + (plans.some(p => p.parameters.some(field => !field.list)) ? ', ValueCodec' : '') + '};',
    ...plans.flatMap(plan => {
      const row = modelType(plan.name) + 'Row'
      const params = plan.parameters.map(p => {
        const t = inputType(p, 3)
        return rustMember(p.name) + ': ' + (t === 'String' ? 'impl Into<String>' : t)
      })
      const convert = plan.parameters.filter(p => inputType(p, 3) === 'String').map(p =>
        '        let ' + rustMember(p.name) + ': String = ' + rustMember(p.name) + '.into();')
      const args = argumentsOf(plan).map(p => p.list ? 'mofu_sync::sql_list(' + rustMember(p.name) + ')' : rustMember(p.name) + '.sql_value()')
      const bound = args.length ? '[' + args.join(', ') + '].into_iter().collect::<Result<Vec<SqlValue>>>()' : 'Result::<Vec<SqlValue>>::Ok(Vec::new())'
      const session = plan.actor ? '_mofu_db: &mofu_sync::Scope' : '_mofu_db: &mofu_sync::Database'
      const result = plan.write ? (plan.result.length ? 'Result<Vec<' + row + '>>' : 'Result<()>') : 'mofu_sync::SqlQuery<' + row + '>'
      const stmt = plan.write ? '_mofu_db.returning_as(' : plan.actor ?
        'mofu_sync::SqlQuery::scoped(_mofu_db, ' + sw(plan.actor) + ', ' + actors(plan) + ', ' : 'mofu_sync::SqlQuery::new(_mofu_db, '
      return [
        ...(plan.result.length ? [
          '    #[derive(Debug, Clone, PartialEq)]',
          '    pub struct ' + row + ' {',
          ...plan.result.map(p => '        pub ' + rustMember(p.name) + ': ' + languageType(p.type, 3) + ','),
          '    }',
        ] : []),
        '    #[allow(clippy::too_many_arguments)]',
        '    pub fn ' + rustMember(plan.name) + '(' + [session, ...params].join(', ') + ') -> ' + result + ' {',
        ...convert,
        '        let _mofu_args = ' + (plan.write && !args.length ? 'Vec::<SqlValue>::new()' : bound + (plan.write ? '?' : '')) + ';',
        ...(plan.write && plan.actor ? [
          '        let _mofu_args = _mofu_db.bind_sql_actor(' + sw(plan.actor) + ', ' + ownerPosition(plan) + ', _mofu_args)?;',
          '        let _mofu_db = _mofu_db.database();',
        ] : []),
        ...(plan.result.length ? [
          '        ' + stmt + sw(plan.sql) + ', _mofu_args, ' +
            (plan.write ? '' : '&[' + plan.reads.map(sw).join(', ') + '], ') + '|_mofu_row| {',
          '            Ok(' + row + ' {',
          ...plan.result.map((p, i) => '                ' + rustMember(p.name) + ': _mofu_row.decode(' + i + ')?,'),
          '            })',
          '        })',
        ] : [
          '        _mofu_db.execute(' + sw(plan.sql) + ', mofu_sync::params_from_iter(_mofu_args))?;',
          '        Ok(())',
        ]),
        '    }',
      ]
    }),
    '}',
  ]
}
