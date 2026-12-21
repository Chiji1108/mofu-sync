import { keywords, type ColumnIR, type TableIR } from '@mofu-sync/definition/schema'
import { kt, sw } from './names.ts'

function limits(column: ColumnIR) {
  return keywords.flatMap(key => {
    const n = column.constraints?.[key]
    return n === undefined ? [] : [{ key, n }]
  })
}

// Names and order are shared by the validation APIs, diagnostics and
// generated SQLite guards. A missing field differs from an explicit NULL.
export function fieldRules(table: TableIR, language: 'swift' | 'kotlin' | 'rust') {
  return table.columns.map(c => {
    const required = !c.nullable && c.default === undefined
    const bounds = limits(c)
    switch (language) {
      case 'swift': {
        const checks = bounds.map(({ key, n }) => sw(key) + ': ' + n).join(', ')
        return '    .init(' + sw(c.name) + ', required: ' + required + ', nullable: ' + c.nullable +
          (checks ? ', limits: [' + checks + ']' : '') + '),'
      }
      case 'kotlin': {
        const checks = bounds.map(({ key, n }) => kt(key) + ' to ' + (Number.isInteger(n) && !String(n).includes('e') ? n + '.0' : n)).join(', ')
        return '        MofuFieldRule(' + kt(c.name) + ', required = ' + required + ', nullable = ' + c.nullable +
          (checks ? ', limits = mapOf(' + checks + ')' : '') + '),'
      }
      case 'rust': {
        const checks = bounds.map(({ key, n }) => '(' + sw(key) + ', ' + n + '_f64)').join(', ')
        return '        mofu_sync::FieldRule { name: ' + sw(c.name) + ', required: ' + required + ', nullable: ' + c.nullable +
          ', limits: &[' + checks + '] },'
      }
    }
  })
}
