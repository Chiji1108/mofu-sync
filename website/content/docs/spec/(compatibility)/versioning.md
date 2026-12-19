---
title: Versioning
---

- **Protocol.** Version 1 has no number of its own, and hello carries none.
  A message is protobuf, so a field can be added to one and an older peer
  passes over it.
- **Definition.** The digest of the app's manifest, in hello
  ([Definition](/docs/spec/definition)). A device never sends a column its
  manifest does not have, and drops a column it receives and does not
  know. When the app is updated and the digest is another, the device
  gives up every cursor and takes each actor whole, so that dropped
  columns arrive. An actor lists the older manifests it takes.

A server is deployed before the apps that need it, so an actor never meets a
table or column it does not know from an honest device; it rejects them.
