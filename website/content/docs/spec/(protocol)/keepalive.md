---
title: Staying connected
---

The device sends the text frame `ping` every 30 seconds and the host answers
with the text frame `pong`. A host answers it without waking the actor where
it can.

Any frame the device hears says the connection is there, a message as much
as a `pong`. A device that has sent `ping` twice and heard nothing since
before the first gives the connection up: it closes it, connects again, and
waits longer between attempts each time, up to a limit.

Every other frame is binary: a protobuf message. A host that is sent any
other frame of text closes the connection.
