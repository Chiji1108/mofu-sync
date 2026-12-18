import * as server from '../../../../packages/durable-objects/src/index.ts'

// The example's workspace asks for attachments, whose bucket of R2 this test's workerd does not have, and for `downstream`, whose
// stream of K2 is not on this machine: it would have nowhere to put a file with the first, and nothing to tell with the second.
// Here they are left out. All else is the server's own.

export * from '../../../../packages/durable-objects/src/index.ts'
export const mofu = ((ctx, { attachments, downstream, ...built }) => server.mofu(ctx, built)) as typeof server.mofu
