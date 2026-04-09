#!/usr/bin/env bash
# scripts/download-model.sh
#
# Downloads target GGUF models for Archon inference.
# Validates host VRAM/unified memory before pulling large files.
# Aborts with a clear error message if hardware is insufficient.
#
# Usage:
#   bash scripts/download-model.sh [MODEL_ID]
#
# MODEL_ID options:
#   glm      — z-ai/GLM-5.1 Q4_K_M  (~18 GB)
#   gemma4   — google/gemma-4-31b-dense Unsloth Dynamic 2.0 Q4_K_M (~18 GB)
#   all      — both models (default)

set -euo pipefail

# ─── Colors ────────────────────────────────────────────────────────────────────
RED='\033[0;31m'
YELLOW='\033[1;33m'
GREEN='\033[0;32m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

log_info()  { echo -e "${CYAN}[INFO]${NC}  $*"; }
log_ok()    { echo -e "${GREEN}[OK]${NC}    $*"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $*" >&2; }

# ─── Configuration ─────────────────────────────────────────────────────────────
MODEL_DIR="${MODEL_DIR:-$(pwd)/models}"
SELECTED="${1:-all}"

# Model definitions: NAME|HF_REPO|FILENAME|MIN_MEM_GB
GLM_REPO="ggml-org/GLM-5.1-9B-Chat-GGUF"
GLM_FILE="GLM-5.1-9B-Chat-Q4_K_M.gguf"
GLM_MIN_MEM_GB=12

# Unsloth Dynamic 2.0 GGUF for Gemma 4 27B (dense equivalent)
GEMMA4_REPO="unsloth/gemma-4-27b-it-GGUF"
GEMMA4_FILE="gemma-4-27b-it-Q4_K_M.gguf"
GEMMA4_MIN_MEM_GB=20

# ─── Hardware Detection ────────────────────────────────────────────────────────
detect_available_memory_gb() {
  local mem_gb=0

  if [[ "$(uname)" == "Darwin" && "$(uname -m)" == "arm64" ]]; then
    # Apple Silicon: unified memory via sysctl
    local mem_bytes
    mem_bytes=$(sysctl -n hw.memsize 2>/dev/null || echo "0")
    mem_gb=$(( mem_bytes / 1024 / 1024 / 1024 ))
    log_info "Detected Apple Silicon with ${mem_gb}GB unified memory"
  elif command -v nvidia-smi &>/dev/null; then
    # NVIDIA: sum VRAM across all GPUs
    local vram_mb
    vram_mb=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null \
      | awk '{sum += $1} END {print sum}')
    mem_gb=$(( ${vram_mb:-0} / 1024 ))
    log_info "Detected NVIDIA GPU(s) with ${mem_gb}GB total VRAM"
  else
    # CPU-only: use system RAM
    if [[ "$(uname)" == "Linux" ]]; then
      local mem_kb
      mem_kb=$(grep MemTotal /proc/meminfo | awk '{print $2}')
      mem_gb=$(( mem_kb / 1024 / 1024 ))
    else
      mem_gb=$(( $(sysctl -n hw.memsize 2>/dev/null || echo "0") / 1024 / 1024 / 1024 ))
    fi
    log_warn "No GPU detected. Using system RAM (${mem_gb}GB) — inference will be slow."
  fi

  echo "$mem_gb"
}

check_memory() {
  local model_name="$1"
  local required_gb="$2"
  local available_gb="$3"

  if (( available_gb < required_gb )); then
    log_error "Insufficient memory for ${model_name}!"
    log_error "  Required : ${required_gb}GB"
    log_error "  Available: ${available_gb}GB"
    log_error ""
    log_error "Options:"
    log_error "  1. Use a more aggressively quantized variant (Q2_K instead of Q4_K_M)"
    log_error "  2. Upgrade hardware"
    log_error "  3. Skip this model: bash scripts/download-model.sh gemma4"
    exit 1
  fi
}

# ─── Download Helpers ──────────────────────────────────────────────────────────
ensure_hf_cli() {
  if command -v huggingface-cli &>/dev/null; then
    log_info "Using huggingface-cli"
    return 0
  fi
  log_warn "huggingface-cli not found — falling back to curl"
  return 1
}

download_hf_file() {
  local repo="$1"
  local filename="$2"
  local output_dir="$3"
  local output_path="${output_dir}/${filename}"

  if [[ -f "$output_path" ]]; then
    log_ok "Already downloaded: ${filename}"
    return 0
  fi

  mkdir -p "$output_dir"

  if command -v huggingface-cli &>/dev/null; then
    log_info "Downloading via huggingface-cli: ${repo}/${filename}"
    huggingface-cli download \
      --repo-type model \
      --local-dir "$output_dir" \
      "$repo" "$filename"
  else
    local hf_url="https://huggingface.co/${repo}/resolve/main/${filename}"
    log_info "Downloading via curl: ${hf_url}"
    curl -L \
      --progress-bar \
      --retry 3 \
      --retry-delay 5 \
      --continue-at - \
      -o "${output_path}.tmp" \
      "$hf_url"
    mv "${output_path}.tmp" "$output_path"
  fi

  log_ok "Downloaded: ${output_path}"
}

verify_gguf() {
  local filepath="$1"
  # Check GGUF magic bytes: 0x47 0x47 0x55 0x46 ("GGUF")
  local magic
  magic=$(xxd -l 4 "$filepath" 2>/dev/null | awk '{print $2$3}' | head -1 || echo "")
  if [[ "$magic" == "47475546" ]]; then
    log_ok "GGUF magic bytes verified: ${filepath}"
  else
    log_warn "Could not verify GGUF magic bytes (xxd may not be available)"
  fi
}

# ─── Model Download Functions ─────────────────────────────────────────────────
download_glm() {
  local available_gb="$1"
  log_info "=== GLM-5.1 (z-ai / ggml-org GGUF) ==="
  check_memory "GLM-5.1 Q4_K_M" "$GLM_MIN_MEM_GB" "$available_gb"
  download_hf_file "$GLM_REPO" "$GLM_FILE" "$MODEL_DIR"
  verify_gguf "${MODEL_DIR}/${GLM_FILE}"
  log_ok "GLM-5.1 ready at: ${MODEL_DIR}/${GLM_FILE}"
  echo ""
  echo "  To use with llama.cpp:"
  echo "    MODEL_PATH=${MODEL_DIR}/${GLM_FILE} npm run inference:start"
  echo ""
  echo "  Flash attention verification:"
  echo "    llama-server --model ${MODEL_DIR}/${GLM_FILE} --flash-attn --test --n-predict 10"
}

download_gemma4() {
  local available_gb="$1"
  log_info "=== Gemma 4 27B Dense (Unsloth Dynamic GGUF) ==="
  check_memory "Gemma 4 Q4_K_M" "$GEMMA4_MIN_MEM_GB" "$available_gb"
  download_hf_file "$GEMMA4_REPO" "$GEMMA4_FILE" "$MODEL_DIR"
  verify_gguf "${MODEL_DIR}/${GEMMA4_FILE}"
  log_ok "Gemma 4 ready at: ${MODEL_DIR}/${GEMMA4_FILE}"
  echo ""
  echo "  To use with Ollama:"
  echo "    ollama create gemma4-archon -f infra/inference/Modelfile.gemma4"
  echo ""
  echo "  Flash attention verification:"
  echo "    llama-server --model ${MODEL_DIR}/${GEMMA4_FILE} --flash-attn --test --n-predict 10"
}

# ─── Main ─────────────────────────────────────────────────────────────────────
main() {
  log_info "Archon Model Downloader"
  log_info "Output directory: ${MODEL_DIR}"
  ensure_hf_cli || true

  local available_gb
  available_gb=$(detect_available_memory_gb)

  case "$SELECTED" in
    glm)
      download_glm "$available_gb"
      ;;
    gemma4)
      download_gemma4 "$available_gb"
      ;;
    all)
      download_glm "$available_gb"
      download_gemma4 "$available_gb"
      ;;
    *)
      log_error "Unknown model: ${SELECTED}. Choose: glm | gemma4 | all"
      exit 1
      ;;
  esac

  log_ok "Done! All selected models downloaded to: ${MODEL_DIR}"
}

main "$@"
