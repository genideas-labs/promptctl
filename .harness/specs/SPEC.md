# Canonical Spec


## PROP-20260402-075926: The intent is to address the challenges caused by hardcoding Large Language Model (LLM) prompts directly in source code, which complicates their management, versioning, testing, and iterative tuning processes. The goal is to find a better way to handle prompt engineering within the software development lifecycle.

- **Type**: semantic_change
- **Intent**: PROMPTCTL_REGISTRY_ENGINE
- **Semantic change**: Yes
- **Approved by**: human at 2026-04-02T07:59:31.618295+00:00
- **Must preserve**: prompt extraction from source code, prompt catalog/registry with versioning, prompt regression testing with fixtures/snapshots, health/reporting features, storage structure for prompts/fixtures/snapshots, CLI-based workflow
- **Non-goals**: LLM model implementation, non-CLI interfaces (e.g., web UI), prompt generation/creation (focus is on extraction/management), integration with non-code sources

Externalize prompts to configuration files (e.g., YAML or JSON) and load them at runtime. This approach balances simplicity, maintainability, and enables version control via existing tools (e.g., Git). For more advanced needs (e.g., prompt analytics, A/B testing), consider a dedicated prompt management system or integrating a prompt engineering library. Start simple and iterate based on complexity and scale.
