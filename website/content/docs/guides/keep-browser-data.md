---
title: Keep a browser from clearing the database
---

For an app in a browser. A browser may clear a site's storage when it is
short of space, and with the database go the changes not yet sent.
Nothing can say so afterwards: the database comes back empty and takes
its sync actors whole, as a new device does.

> **Proposed API.** Nothing is implemented, so these steps cannot be run
> yet. The code is taken from [the example app](/docs/build) and may change
> before the first release ([Packages](/docs/ecosystem/packages#the-proposed-api)).

1. **Ask whether the browser has promised to keep it.** `sync.kept()`
   says.
2. **If not, ask it to**, with the browser's own
   `navigator.storage.persist()`. A browser may grant it silently, ask
   the person, or refuse.
3. **If it will not, tell the person**, where they would otherwise trust
   that work done offline is safe.

```ts title="web/src/keep.ts"
// A browser may clear a site's storage, and what was not yet sent with
// it. The app asks the browser to keep it, and says so if it will not.
if (!(await sync.kept()) && !(await navigator.storage.persist())) {
  console.warn('Changes made offline may be lost if the browser clears this site')
}
```

## What to watch for

- **Ask at a moment that makes sense to the person**, such as their
  first edit. Some browsers decide by how much the site is used.
- **A private window keeps nothing** once it is closed, whatever is
  promised.
- **Whether Mofu can tell that a database was cleared** is an
  [open question](/docs/project/open-questions).

More on a browser as a device:
[In a browser](/docs/architecture/device#in-a-browser).
