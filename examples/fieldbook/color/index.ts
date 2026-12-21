import { defineExtension, type ExtensionWrite } from '@mofu-sync/orm/schema'

export const color = defineExtension({
  id: 'example.color',
  version: 1,
  type: 'ColorCode',
  storage: 'value',
  typescript: '@example/color',
  swift: 'ExampleColor',
  kotlin: 'dev.example.color',
  artifact: 'dev.example:color',
  rust: 'example-color',
})

export class ColorCode {
  readonly hex: string
  constructor(hex: string) {
    if (typeof hex !== 'string' || !/^#[0-9A-F]{6}$/.test(hex)) throw new Error('Expected #RRGGBB')
    this.hex = hex
  }
  static encode(value: ColorCode) {
    return new ColorCode(value.hex).hex
  }
  static decode(text: string) {
    return new ColorCode(text)
  }
  static validate({ after }: ExtensionWrite) {
    if (after !== null) ColorCode.decode(after)
  }
}
