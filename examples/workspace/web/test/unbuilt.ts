import * as server from '../../../../packages/durable-objects/src/index.ts'

// The example's workspace asks for attachments and `downstream`, which are not built, and the server would not start with them.
// Here they are left out. All else is the server's own.

export * from '../../../../packages/durable-objects/src/index.ts'
export const mofu = ((ctx, { attachments, downstream, ...built }) => server.mofu(ctx, built)) as typeof server.mofu
