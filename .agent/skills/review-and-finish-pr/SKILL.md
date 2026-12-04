---
name: review-and-finish-pr
description: Review and fix Quantified Self changes, confirm an existing PR's checks, or resume work on its branch. Use for review and fix requests and same-PR follow-through.
---

# Review and finish an existing PR

Use [the maintainer workflow](../../../docs/agent-workflows.md#review-and-finish-a-change) to orient to the checkout, base, and PR. Review the current diff against its intended behavior and affected repository rules. When the request includes fixes, address the findings, exercise the paths they affected, and reassess the final diff. A findings-only review ends with evidence and priorities.

For verified fixes, follow [the root commit and push policy](../../../AGENTS.md#commits-prs-and-releases). When it authorizes an update to an existing feature PR, verify the remote head matches the local commit and attach current evidence. If asked to wait on checks, follow the checks for that head through completion and investigate failures in scope.

The [Git and release effects table](../../../docs/agent-workflows.md#git-and-release-effects) applies before any branch, merge or release action. Use the short handoff in the guide when work will continue across chats.
