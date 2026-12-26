---
name: mcp-metric-surface
description: Update Quantified Self MCP tools, exposed data, consent, or bundled guidance. Also use for Training planning features that change what users can plan, save, read, or do. Style-only or copy-only fixes to existing UI follow the local UI rules.
---

# MCP metric surface

Use the relevant [MCP server contract](../../../docs/mcp-server.md) and the [shared implementation and verification contract](references/contracts-and-verification.md). Select the references for the affected data or permission boundary. Cross-domain changes can require more than one. For style-only or copy-only fixes that preserve data, actions and public contracts, use the local UI rules and record the no-impact rationale.

| Change | Read |
| --- | --- |
| Sports Lib stats, body measurements, manual Health entries, recorded Health or Sleep | [Metrics, Health and Sleep](references/metrics-health-and-sleep.md) |
| Training-derived kinds, plans, workouts, proposals, Assistant or provider delivery | [Training](references/training.md) and the relevant [Training maintenance entry points](../../../docs/training-workspace.md#maintenance-entry-points) |
| Activity details, samples, saved routes, event content or Timeline notes | [Activities, routes and owner content](references/activities-routes-and-content.md) |
| OAuth consent UI, server instructions, plugin metadata or bundled skills | [OAuth consent and plugin](references/consent-and-plugin.md) |

A new stored field needs an exposure decision and explicit projection. Preserve scope isolation, privacy, and the registered contract. Training planning changes require MCP impact review even when the code is only in the frontend or Functions. For a Sports Lib version or parser change, also follow the [Sports Lib upgrade and reparse skill](../sports-lib-upgrade-and-reparse/SKILL.md).

For changes that affect tool selection, response interpretation or approval behavior, follow the [MCP behavioral evaluation](../../../docs/mcp-server.md#behavioral-evaluation). Review the [Assistant evaluation](../../../docs/assistant.md#model-output-evaluation) independently when the same feature affects the built-in Assistant.
