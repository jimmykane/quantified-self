# OAuth consent and plugin distribution

- **Local plugin or bundled workflow skill:** keep `plugins/quantified-self/plugin.template.json`, the repo-local
  marketplace, branding, the three manifest-level starter prompts, and all seven focused/cross-domain workflow skills
  aligned with the public MCP surface. Review the affected single-domain skill and the cross-domain skill whenever a
  domain changes. Do not duplicate complete tool names or metric IDs in a skill; make it discover authoritative runtime
  tools and catalogs. Keep each skill's `agents/openai.yaml` prompt, one hosted MCP dependency, and implicit-invocation
  policy aligned. Keep the ChatGPT technical app ID and generated cache-busted bundle files out of Git.
- **OAuth consent UI:** initialize selected permissions from the complete validated scope list returned for the
  authorization request. Every requested current and future scope starts checked. Do not maintain per-scope default-off
  filters. Users must remain able to uncheck independent scopes before approval; removing a parent scope must remove and
  disable its dependent child scopes. Preselection is presentation state only and never creates or expands a grant
  without explicit approval.
