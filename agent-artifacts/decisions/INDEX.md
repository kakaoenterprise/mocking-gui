---
version: 1.0.0
name: 'ADR Master Index'
description: 'Global ADR list — all ADRs exist only in this folder and follow a global sequence (ADR-NNNN)'
---

# ADR Master Index

| ID                                                                  | Title                                                                                            | Status                 | Run                                      | Date       |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------- | ---------------------------------------- | ---------- |
| [ADR-0001](ADR-0001-cookie-based-ssr-state-store.md)                | Selecting a Cookie-Based SSR State Synchronization Store                                         | Accepted               | 2026-07-01-ssr-state-sync                | 2026-07-01 |
| [ADR-0002](ADR-0002-remove-debounce-immediate-sync.md)              | Removing Debounce from Cookie Synchronization for Immediate Sync                                 | Accepted               | 2026-07-01-ssr-state-sync                | 2026-07-01 |
| [ADR-0003](ADR-0003-multi-cookie-split.md)                          | Overcoming Cookie Size Limits with Multi-Cookie Split                                            | Superseded by ADR-0008 | 2026-07-01-ssr-state-sync                | 2026-07-01 |
| [ADR-0004](ADR-0004-environment-aware-error-handling.md)            | Environment-Aware Error Handling Strategy for State Synchronization                              | Accepted               | 2026-07-01-ssr-state-sync                | 2026-07-01 |
| [ADR-0005](ADR-0005-normalize-kebab-case-path-params.md)            | Normalize kebab-case OpenAPI path params to underscore identifiers                               | Proposed               | 2026-07-16-swagger-hyphen-param-mismatch | 2026-07-23 |
| [ADR-0006](ADR-0006-handler-url-colon-literal-format.md)            | Handler URL format — colon after a non-slash is a literal; MSW escaping only at the MSW boundary | Proposed               | 2026-10-07-escaped-colon-handler-key     | 2026-10-09 |
| [ADR-0007](ADR-0007-entry-point-policy.md)                          | Subpath entry policy: type-only root, domain subpaths, experimental staging entry                | Proposed               | 2026-09-11-entry-point-policy            | 2026-09-11 |
| [ADR-0008](ADR-0008-single-cookie-budget-hashed-sync-format.md)     | Single-Cookie Budget and Hashed v2 Sync Format (supersedes ADR-0003)                             | Accepted               | 2026-10-08-ssr-sync-cookie-431           | 2026-10-08 |
| [ADR-0009](ADR-0009-openapi-codegen-replaces-runtime-swagger.md)    | Build-time OpenAPI codegen replaces runtime Swagger loading                                      | Proposed               | 2026-11-16-openapi-codegen               | 2026-11-16 |
| [ADR-0010](ADR-0010-generated-handler-base-url.md)                  | Generated handler base URL is a codegen-time literal                                             | Proposed               | 2026-11-16-openapi-codegen               | 2026-11-16 |
| [ADR-0011](ADR-0011-handler-provenance-and-duplicate-precedence.md) | Handler provenance fields and duplicate precedence in `mocks`                                    | Proposed               | 2026-11-16-openapi-codegen               | 2026-11-16 |
| [ADR-0012](ADR-0012-sync-cookie-after-swagger-removal.md)           | SSR sync cookie after Swagger removal (amends ADR-0008)                                          | Proposed               | 2026-11-16-openapi-codegen               | 2026-11-16 |
| [ADR-0013](ADR-0013-codegen-cli-packaging.md)                       | Codegen CLI packaging — `bin` in the main package with a Node-only build                         | Proposed               | 2026-11-16-openapi-codegen               | 2026-11-16 |
| [ADR-0014](ADR-0014-handler-store-session-storage.md)               | Handler store persists to sessionStorage with a one-time legacy migration                        | Proposed               | 2026-11-30-session-storage               | 2026-11-30 |
| [ADR-0015](ADR-0015-per-tab-session-id.md)                          | Per-tab session ID with BroadcastChannel duplicate detection (identification only)               | Proposed               | 2026-11-30-session-storage               | 2026-11-30 |
| [ADR-0016](ADR-0016-standalone-mock-server.md)                      | Standalone mock server with per-session state (experimental)                                     | Superseded by ADR-0017 | 2026-11-19-standalone-mock-server        | 2026-11-19 |
| [ADR-0017](ADR-0017-in-app-sessions-per-request-server-mocking.md)  | In-app mock sessions and per-request server mocking (experimental)                               | Proposed               | 2026-11-30-agent-test-automation         | 2026-12-10 |
| [ADR-0018](ADR-0018-panel-state-as-tab-session.md)                  | Panel state as a tab session in the store for server-rendered apps (experimental)                | Proposed               | 2026-11-30-agent-test-automation         | 2026-12-22 |
