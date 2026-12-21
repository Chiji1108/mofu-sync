---
title: Roadmap
description: Work to evaluate before a stable release.
---

Use [project status](/docs/project/status) for implemented features. These are engineering priorities, with no release dates.

## Before release

- Validate upgrades from real application backups. Include raw writers, simultaneous app and widget access, long offline periods and changes awaiting a server decision.
- Measure resource use on physical phones and watches. Characterize background execution and battery cost for realistic poll schedules.
- Test production traffic across regions. Measure hot actors, large groups, account directory admission and retries after sustained outages.
- Define release packaging and migration compatibility across the four languages. Keep extension implementations interoperable through common fixtures.

## Future investigations

- Selective undo that preserves subsequent edits from another device.
- An inspector for pending writes, failed changes, subscription dependencies and cross-actor retries.
- History compaction for collaborative text and ordering, with a recovery plan for offline devices.

The last group describes proposals. No Studio application or general-purpose undo API ships in this checkout.
