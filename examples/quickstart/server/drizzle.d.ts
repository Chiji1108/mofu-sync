// What Drizzle Kit writes for a Durable Object is JavaScript.
declare module '*/migrations.js' {
  const migrations: Parameters<typeof import('drizzle-orm/durable-sqlite/migrator').migrate>[1]
  export default migrations
}
