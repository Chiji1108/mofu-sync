// For the type check, which does not read a `.vue` file: that there is a component in it.
declare module '*.vue' {
  import type { Component } from 'vue'
  const component: Component
  export default component
}
