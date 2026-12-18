#!/usr/bin/env bash
# install.sh — Install Stride skills for Pi (https://github.com/badlogic/pi-mono)
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/cheezy/stride-pi/main/install.sh | bash
#
# Or clone and run locally:
#   ./install.sh
#
# Installs globally to ~/.pi/agent/ (Pi's auto-discovery root for all projects).
# Use --project to install into .pi/ in the current directory instead.

set -euo pipefail

REPO="https://github.com/cheezy/stride-pi.git"
GLOBAL_DIR="$HOME/.pi/agent"
MODE="global"
# Extensions (hook-bridge + subagent-dispatch) ship BY DEFAULT so lifecycle
# hooks auto-fire out of the box, mirroring the zero-config wiring of the
# Claude Code plugin. Use --no-extensions (alias --skills-only) to opt out.
INSTALL_EXTENSION="true"

for arg in "$@"; do
  case "$arg" in
    --project) MODE="project" ;;
    --no-extensions|--skills-only) INSTALL_EXTENSION="false" ;;
    --with-extension) INSTALL_EXTENSION="true" ;;  # back-compat no-op; extensions are now the default
    --help|-h)
      echo "Usage: install.sh [--project] [--no-extensions]"
      echo ""
      echo "  (default)          Install globally to ~/.pi/agent/ (available in all projects),"
      echo "                     including the hook-bridge + subagent-dispatch extensions so"
      echo "                     lifecycle hooks auto-fire and dispatch_agent is available."
      echo "  --project          Install to .pi/ in the current directory"
      echo "  --no-extensions    Skills only — skip the TypeScript extensions (alias: --skills-only)."
      echo "                     Hooks then run via the manual fallback documented in the skills."
      echo "  --with-extension   Deprecated: extensions now install by default (accepted as a no-op)"
      exit 0
      ;;
  esac
done

if [ "$MODE" = "project" ]; then
  INSTALL_DIR=".pi"
  echo "Installing Stride for Pi into .pi/ (project-local)..."
else
  INSTALL_DIR="$GLOBAL_DIR"
  echo "Installing Stride for Pi into ~/.pi/agent/ (global)..."
fi

# Create directories
mkdir -p "$INSTALL_DIR/skills"

# Clone to temp directory
TMPDIR=$(mktemp -d)
trap 'rm -rf "$TMPDIR"' EXIT

echo "Downloading from $REPO..."
if ! git clone --quiet --depth 1 "$REPO" "$TMPDIR/stride-pi"; then
  echo "Error: failed to clone $REPO" >&2
  echo "Verify git is installed and the repository is reachable." >&2
  exit 1
fi

# Copy skills (each skill is a directory with SKILL.md). (W3009) The whole
# folder is copied, not just SKILL.md: stride-workflow ships the continuous-mode
# scripts (stride-wait.sh, stride-continuous.sh, stride-skip-list.sh) and
# optional-continuous-mode.md
# beside its SKILL.md, and the skill runs them from its own folder.
skill_count=$(find "$TMPDIR/stride-pi/skills" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')
echo "Installing $skill_count skills..."
for skill_dir in "$TMPDIR/stride-pi/skills"/*/; do
  [ -d "$skill_dir" ] || continue
  skill_name=$(basename "$skill_dir")
  # Skip placeholder directories (.gitkeep-only) that have no SKILL.md
  [ -f "$skill_dir/SKILL.md" ] || continue
  mkdir -p "$INSTALL_DIR/skills/$skill_name"
  cp -R "$skill_dir"/. "$INSTALL_DIR/skills/$skill_name/"
done

# (W3009) Copy the prompt templates. Pi turns each prompts/<name>.md into the
# /<name> command, so prompts/work-continuously.md becomes /work-continuously.
prompt_count=0
if [ -d "$TMPDIR/stride-pi/prompts" ]; then
  mkdir -p "$INSTALL_DIR/prompts"
  for prompt_file in "$TMPDIR/stride-pi/prompts"/*.md; do
    [ -f "$prompt_file" ] || continue
    cp "$prompt_file" "$INSTALL_DIR/prompts/"
    prompt_count=$((prompt_count + 1))
  done
fi

# Copy AGENTS.md to project root if --project, or to global dir
if [ "$MODE" = "project" ]; then
  cp "$TMPDIR/stride-pi/AGENTS.md" ./AGENTS.md
  echo "Copied AGENTS.md to project root"
else
  cp "$TMPDIR/stride-pi/AGENTS.md" "$INSTALL_DIR/AGENTS.md"
  echo "Copied AGENTS.md to $INSTALL_DIR/"
  echo ""
  echo "Note: Copy AGENTS.md to each project that uses Stride (Pi walks up parent directories to find it):"
  echo "  cp ~/.pi/agent/AGENTS.md ./AGENTS.md"
fi

# Optionally install the subagent-dispatch extension
extension_count=0
if [ "$INSTALL_EXTENSION" = "true" ]; then
  mkdir -p "$INSTALL_DIR/extensions"
  for ext_dir in "$TMPDIR/stride-pi/extensions"/*/; do
    [ -d "$ext_dir" ] || continue
    ext_name=$(basename "$ext_dir")
    # Skip placeholder directories (.gitkeep-only) that have no index.ts
    [ -f "$ext_dir/index.ts" ] || continue
    echo "Installing extension: $ext_name"
    mkdir -p "$INSTALL_DIR/extensions/$ext_name"
    cp -R "$ext_dir"/. "$INSTALL_DIR/extensions/$ext_name/"
    extension_count=$((extension_count + 1))
  done

  # (W2609) Record the installed version for the stride-workflow Step 0
  # update check. Only the root package.json carries the release version, and
  # a loose install copies no root package.json (the nested extension
  # manifests it does copy are never bumped), so the check reads this record
  # instead. Every step here is fail-soft: an unparsable version or a failed
  # write leaves no record (and removes an old one) but never stops the install.
  # The old record is removed first and the new one written with noclobber, so
  # a link planted at that path is replaced, never written through.
  version_record="$INSTALL_DIR/extensions/hook-bridge/.stride-pi-version"
  if [ -f "$TMPDIR/stride-pi/extensions/hook-bridge/index.ts" ] && [ -d "$INSTALL_DIR/extensions/hook-bridge" ]; then
    installed_version=$(sed -n '/^[[:space:]]*"version"[[:space:]]*:/{s/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p;q;}' "$TMPDIR/stride-pi/package.json" 2>/dev/null || true)
    # Keep identical to VERSION_RE in extensions/hook-bridge/check-plugin-current.ts.
    version_re='^[0-9]{1,9}(\.[0-9]{1,9}){0,5}(-[0-9A-Za-z.-]{1,32})?$'
    rm -f "$version_record" 2>/dev/null || true
    if [[ "$installed_version" =~ $version_re ]] && ( set -C; printf '%s\n' "$installed_version" > "$version_record" ) 2>/dev/null; then
      echo "Recorded stride-pi $installed_version for the Step 0 update check"
    else
      rm -f "$version_record" 2>/dev/null || true
    fi
  fi
else
  # (W2609) Skills only: there is no update check to feed. An earlier full
  # install may have left a version record behind; remove it so the leftover
  # check stays silent rather than report a version this run did not install.
  rm -f "$INSTALL_DIR/extensions/hook-bridge/.stride-pi-version" 2>/dev/null || true
fi

echo ""
echo "Stride for Pi installed successfully!"
echo ""
echo "Installed:"
echo "  Skills:     $(find "$INSTALL_DIR/skills" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ') skills"
echo "  Prompts:    $prompt_count prompt template(s) (/work-continuously)"
if [ "$INSTALL_EXTENSION" = "true" ]; then
  echo "  Extensions: $extension_count extension(s)"
fi
echo ""
echo "Next steps:"
echo "  1. Create .stride_auth.md with your API credentials (see README)"
echo "  2. Create .stride.md with your hook commands"
echo "  3. Add .stride_auth.md to .gitignore"
echo "  4. Invoke the stride-workflow skill to begin the task lifecycle"
if [ "$INSTALL_EXTENSION" = "true" ]; then
  echo ""
  echo "The hook-bridge extension is installed, so your .stride.md lifecycle hooks"
  echo "fire automatically (no extra step). subagent-dispatch adds the dispatch_agent tool."
else
  echo ""
  echo "Installed skills only (--no-extensions). Lifecycle hooks will NOT auto-fire —"
  echo "run them via the manual fallback documented in the skills, or re-install without"
  echo "--no-extensions to add the hook-bridge + subagent-dispatch extensions."
fi
