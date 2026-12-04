---
name: production-log-triage
description: Investigate Quantified Self production health or a reported failure. Use for requests such as check logs, any errors, or check logs since deploy.
---

# Production log triage

Follow the [production log triage runbook](../../../docs/production-log-triage.md). Use its project, time window and deployment-baseline rules. Narrow to the affected provider, worker or revision when the request supplies one.

Correlate attempts with the latest durable outcomes and report recovered, actionable and unknown cases separately. Include the checked scope and window, counts and their basis, evidence, and any gaps in access or telemetry. Keep private details out of the report.

This workflow authorizes read-only diagnosis. Approval for a patch, replay, message or production change is separate. Use the incident evidence to scope any requested follow-up.
