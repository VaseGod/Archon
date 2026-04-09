# Phase 1 — Inference Layer Setup

> Local inference server with flash attention support.
> Supports two backends: **Ollama** (recommended for Apple Silicon / NVIDIA) and **llama.cpp** (maximum control, CPU fallback).

---

## Prerequisites

| Tool | Version | Install |
|------|---------|---------|
| Node.js | ≥ 20 | `brew install node` |
| Ollama | ≥ 0.4 | `brew install ollama` |
| llama.cpp | latest | `brew install llama.cpp` |
| Hugging Face CLI | any | `pip install huggingface-hub` (optional, falls back to curl) |

---

## Quick Start

### 1. Install dependencies
```bash
cd $(git rev-parse --show-toplevel)
npm install
```

### 2. Configure environment
```bash
cp .env.example .env
# Edit .env:
#   OLLAMA_HOST=http://localhost:11434  (Ollama backend)
#   MODEL_PATH=/path/to/model.gguf      (llama-cpp backend)
```

### 3. Download models
```bash
# Download both target models (validates VRAM first)
bash scripts/download-model.sh

# Or one at a time:
bash scripts/download-model.sh glm      # GLM-5.1 Q4_K_M (~18 GB)
bash scripts/download-model.sh gemma4   # Gemma 4 27B Q4_K_M (~18 GB)
```

### 4. Start inference server
```bash
npm run inference:start
```

The server auto-detects your hardware and picks the optimal backend:

| Hardware | Backend Chosen |
|----------|---------------|
| Apple Silicon ≥ 32GB unified memory | Ollama (Metal) |
| Apple Silicon < 32GB | llama-cpp |
| NVIDIA ≥ 12GB VRAM | Ollama (CUDA) |
| NVIDIA < 12GB VRAM | llama-cpp |
| CPU only | llama-cpp |

Force a specific backend:
```bash
INFERENCE_BACKEND=llama-cpp npm run inference:start
INFERENCE_BACKEND=ollama    npm run inference:start
```

---

## Target Models

### z-ai / GLM-5.1
- **HF Repo**: `ggml-org/GLM-5.1-9B-Chat-GGUF`
- **File**: `GLM-5.1-9B-Chat-Q4_K_M.gguf`
- **Size**: ~6 GB (Q4_K_M)
- **Min memory**: 12 GB unified/VRAM
- **GGUF source**: https://huggingface.co/ggml-org/GLM-5.1-9B-Chat-GGUF

### google/gemma-4-27b-dense (Unsloth Dynamic 2.0)
- **HF Repo**: `unsloth/gemma-4-27b-it-GGUF`
- **File**: `gemma-4-27b-it-Q4_K_M.gguf`
- **Size**: ~16 GB (Q4_K_M)
- **Min memory**: 20 GB unified/VRAM
- **GGUF source**: https://huggingface.co/unsloth/gemma-4-27b-it-GGUF

---

## Flash Attention Verification

### Ollama
```bash
# Check that flash attention is enabled in server logs
OLLAMA_FLASH_ATTENTION=1 ollama serve &
ollama run glm-5.1:q4_k_m "Hello"
# Look for: "flash_attn = 1" in ollama logs
```

### llama.cpp
```bash
llama-server \
  --model ./models/GLM-5.1-9B-Chat-Q4_K_M.gguf \
  --flash-attn \
  --n-predict 20 \
  --prompt "Hello, world"
# Look for: "flash_attn = 1" in output
```

---

## Environment Variables Reference

| Variable | Default | Description |
|----------|---------|-------------|
| `OLLAMA_HOST` | `http://localhost:11434` | Ollama server URL |
| `OLLAMA_MODEL` | `glm-5.1:q4_k_m` | Model name in Ollama registry |
| `OLLAMA_FLASH_ATTENTION` | `true` | Enable flash attention (`false` to disable) |
| `OLLAMA_MEMORY_CEILING_GB` | `80` | Max memory Ollama may use |
| `MODEL_PATH` | _(required for llama-cpp)_ | Absolute path to GGUF file |
| `LLAMA_CPP_THREADS` | `0` (auto) | CPU threads |
| `LLAMA_CPP_CTX_WINDOW` | `4096` | Context window (tokens) |
| `LLAMA_CPP_FLASH_ATTENTION` | `true` | Enable flash attention |
| `LLAMA_CPP_N_GPU_LAYERS` | `-1` (all) | GPU layers to offload |
| `INFERENCE_BACKEND` | _(auto)_ | Force `ollama` or `llama-cpp` |

---

## Smoke Tests
```bash
npm test -- --testPathPattern="infra/inference|lib/__tests__/hardware"
```
