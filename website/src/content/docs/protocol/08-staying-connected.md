---
title: "8. Staying connected"
sidebar:
  order: 8
---

The device sends the text frame `ping` every 30 seconds and expects the text
frame `pong`. A host answers it without waking the actor where it can. A
device that hears nothing for two intervals reconnects, and waits longer
between attempts each time, up to a limit.

Every other frame is binary: a protobuf message.
