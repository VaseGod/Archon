# Archon

> Local-first, privacy-preserving multi-agent system. No proprietary cloud API in the critical inference path.

## Architecture Overview

```
archon/
├── lib/              # Shared utilities (hardware detection, logger)
├── infra/inference/  # Backend configs + server entry point
├── mcp/              # MCP servers (Postgres, Confluence, Jira)
├── automation/       # Task classifier, skill generator, dev loop
├── scripts/          # Shell helpers (model download, setup)
├── skills/           # Auto-generated skill definition files
├── logs/             # Structured JSON logs (gitignored)
└── edge/android/     # Native Android edge agent (Kotlin/Gradle)
```

## Quick Start

```bash
# 1. Clone and install
git clone https://github.com/yourorg/archon.git
cd archon
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env with your credentials

# 3. Download models
bash scripts/download-model.sh

# 4. Start inference server
npm run inference:start

# 5. Start MCP servers
npm run mcp:start

# 6. Launch dev loop
npm run loop:start
```

## Phases

| Phase | Goal | Entry Point |
|-------|------|-------------|
| [1 — Inference](infra/inference/README.md) | Local inference via Ollama / llama.cpp | `npm run inference:start` |
| 2 — MCP | Agent tool discovery (Postgres, Confluence, Jira) | `npm run mcp:start` |
| 3 — Dev Loop | Async GitHub issue → code → commit cycle | `npm run loop:start` |
| 4 — Android Edge | On-device AI (Gemma 4, CameraX, Whisper) | `edge/android/` |

## Requirements

- Node.js ≥ 20
- Ollama ≥ 0.4 **or** llama.cpp server binary in PATH
- Apple Silicon M-series (128GB+) **or** NVIDIA RTX 4090/5090
- Android Studio (Phase 4 only)

## Testing

```bash
npm test           # all smoke tests
npm run typecheck  # TypeScript strict check
npm run lint       # ESLint (no warnings)
```

## License

MIT
