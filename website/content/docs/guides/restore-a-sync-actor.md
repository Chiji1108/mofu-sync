---
title: Put a sync actor back, end it, or list them
---

For whoever operates the app: a workspace was damaged and must go back
to how it was yesterday, or is closed for good.

> **Proposed API.** Nothing is implemented, so these steps cannot be run
> yet. The code is taken from [the example app](/docs/build) and may change
> before the first release ([Packages](/docs/ecosystem/packages#the-proposed-api)).

All three go through the control plane, the one thing kept outside each
actor ([The control plane](/docs/architecture/control-plane)).

```ts title="server/admin.ts"
export async function putBack(env: Env, workspace: string, to: Date) {
  // The epoch is raised first, then the actor goes back; every device takes it whole.
  await restore({ actors: env.WORKSPACES, name: workspace, control: d1(env.CONTROL), to })
}

export async function close(env: Env, workspace: string) {
  // Marked ended, said downstream, and only then deleted.
  await end({ actors: env.WORKSPACES, name: workspace, control: d1(env.CONTROL) })
}

export async function live(env: Env) {
  return (await actors(d1(env.CONTROL))).filter((a) => a.state === 'live')
}
```

## Put one back

1. Choose the moment to go back to. Cloudflare keeps a Durable Object's
   storage for thirty days.
2. Call `restore`. Do not restore the Durable Object by any other way:
   an actor that goes back without its epoch being raised looks the same
   to devices that have seen its later versions, and they would not
   agree with it.

What follows: every device connected to it is closed, connects again,
and takes the actor whole. Changes a device had not yet sent are sent
again and judged against the actor as it now is. Changes the actor had
confirmed after that moment are gone, on every device.

## End one

Call `end`. It is marked ended first, so the Worker turns devices away
and the Durable Object is not made again by a late request; then what
is downstream is told; then its storage is deleted.

## List them

`actors` reads the registry. Use it for anything that must visit every
actor, such as a new reader downstream.

## What to watch for

- **The control plane's own database must not go back in time.** An
  epoch that falls is the one thing this cannot mend.
- **Restoring is for the operator, not for a person's "undo".** It takes
  everyone's later changes with it.
