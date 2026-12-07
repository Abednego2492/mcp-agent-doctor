# MCP Agent Doctor

An offline linter for MCP tool manifests. Give it a local JSON file and it points to metadata you may want to fix before agents see it.

## Run locally

Requires Node.js 18 or newer. There are no runtime dependencies and nothing to install:

```bash
node bin/mcp-agent-doctor.js --help
node bin/mcp-agent-doctor.js examples/after.json
node bin/mcp-agent-doctor.js examples/after.json --json
npm run demo
npm test
```

Use a local tool array, a manifest with a `tools` array, or a previously saved JSON-RPC response with `result.tools`. The CLI does not capture traffic. It checks a regular JSON file up to 2 MiB and accepts at most 1,000 tools.

## What it checks

- Blank, malformed and duplicate tool names.
- Missing tool and property descriptions, missing input schema, malformed `required`, or undocumented required names within a property map.
- Missing or nonboolean MCP hints: `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint`. Set hints only when accurate.
- Prompt-like wording in tool or schema metadata. The heuristic reports a JSON Pointer and matching source line candidates when available; it never prints the matched description. JSON Pointer is the authoritative location if duplicate descriptions share multiple candidate lines.
- Large tool definitions, using serialized UTF-8 bytes divided by four as a rough estimate. This is neither a model tokenizer nor a provider bill. A warning means one definition exceeds 500 estimated tokens.

## Synthetic demo

| Fixture | Errors | Warnings | Info | Estimated definition tokens |
| --- | ---: | ---: | ---: | ---: |
| Before | 1 | 3 | 4 | 47 |
| After | 0 | 0 | 0 | 86 |

The corrected fixture uses more tokens because it documents the input and adds behavior hints. Both fixtures are synthetic. There is no score or claimed benchmark on reference servers.

## Boundaries

The CLI reads JSON as data. It never connects to MCP servers, starts child commands, invokes tools, fetches references, or reads credentials. It does not check tool behavior or implement a full JSON Schema validator. Warnings are review prompts, not proof of prompt injection. Annotation hints are advisory and do not enforce permissions. Review your file for secrets before sharing any report; JSON Pointer paths include property names from your manifest.

Exit status: `0` for no lint errors (warnings and info can remain), `1` for lint errors, `2` for unreadable/invalid input or bad usage. `--demo` exits 0 if both synthetic fixtures are read and linted; its expected error is printed as part of the comparison.

MIT license.
