#!/bin/sh
set -eu

publishers=false
dry_run=false
for arg in "$@"; do
  case "$arg" in
    --publishers) publishers=true ;;
    --dry-run) dry_run=true ;;
    *) printf 'Usage: %s [--publishers] [--dry-run]\n' "$0" >&2; exit 2 ;;
  esac
done

repo=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
app_home=${HERDR_APP_HOME:-"$HOME/.config/herdr-app"}
mods_dir=$app_home/mods

# Check all destinations before replacing any managed copy.
conflicts=''
for mod in workstreams workstreams-menu workstreams-tabs workstreams-pane workstreams-toast workstreams-notifications agent-link; do
  source_dir=$repo/mods/$mod
  dest=$mods_dir/$mod
  marker=$dest/.$mod-source
  if [ -L "$dest" ]; then
    if [ "$(CDPATH= cd -- "$dest" 2>/dev/null && pwd -P || :)" != "$source_dir" ]; then
      printf 'Refusing to replace a different link: %s\n' "$dest" >&2
      $dry_run || exit 1
      conflicts="$conflicts $mod"
    fi
  elif [ -e "$dest" ] && [ "$(CDPATH= cd -- "$dest" 2>/dev/null && pwd -P || :)" != "$source_dir" ]; then
    if [ ! -f "$marker" ] || [ "$(cat "$marker")" != "$source_dir" ]; then
      printf 'Refusing to replace an existing folder: %s\n' "$dest" >&2
      $dry_run || exit 1
      conflicts="$conflicts $mod"
    fi
  fi
done

$dry_run || mkdir -p -- "$mods_dir"
for mod in workstreams workstreams-menu workstreams-tabs workstreams-pane workstreams-toast workstreams-notifications agent-link; do
  source_dir=$repo/mods/$mod
  dest=$mods_dir/$mod
  if $dry_run; then
    case " $conflicts " in
      *" $mod "*) printf 'Would skip conflicting mod: %s\n' "$dest"; continue ;;
    esac
    printf 'Would install copy: %s (from %s)\n' "$dest" "$source_dir"
    continue
  fi
  if [ ! -L "$dest" ] && [ -d "$dest" ] && [ "$(CDPATH= cd -- "$dest" && pwd -P)" = "$source_dir" ]; then
    printf 'Already installed: %s\n' "$dest"
    continue
  fi
  if [ -L "$dest" ]; then rm -- "$dest"; fi
  mkdir -p -- "$dest"
  rsync -a --delete --exclude="/.$mod-source" --exclude=/gpui-kit.d.ts --exclude=/herdr.d.ts --exclude=/jsconfig.json "$source_dir/" "$dest/"
  printf '%s\n' "$source_dir" > "$dest/.$mod-source"
  printf 'Installed copy: %s (from %s)\n' "$dest" "$source_dir"
done

# The agent-facing CLI, linked so it follows this checkout. Never replaces another file.
bin_dir=${HERDR_WORKSTREAMS_BIN:-"$HOME/.local/bin"}
cli=$bin_dir/herdr-workstreams
$dry_run || mkdir -p -- "$bin_dir"
if [ -L "$cli" ] && [ "$(readlink -- "$cli")" = "$repo/bin/herdr-workstreams.mjs" ]; then
  printf 'Already linked: %s\n' "$cli"
elif [ -e "$cli" ] || [ -L "$cli" ]; then
  printf 'Skipped the CLI, something else is at %s\n' "$cli" >&2
elif $dry_run; then
  printf 'Would link CLI: %s -> %s\n' "$cli" "$repo/bin/herdr-workstreams.mjs"
else
  ln -s -- "$repo/bin/herdr-workstreams.mjs" "$cli"
  printf 'Linked CLI: %s\n' "$cli"
fi
case ":$PATH:" in *":$bin_dir:"*) ;; *) printf 'Note: %s is not on PATH; agents can run %s directly.\n' "$bin_dir" "$cli" ;; esac

install_publisher() {
  source_file=$repo/publishers/$1/herdr-glance.$2
  dest_file=$3/herdr-glance.$2
  if [ -L "$dest_file" ] && [ "$(readlink -- "$dest_file")" = "$source_file" ]; then
    printf 'Already linked: %s\n' "$dest_file"
  elif [ -f "$dest_file" ] && [ ! -L "$dest_file" ] && cmp -s -- "$source_file" "$dest_file"; then
    if $dry_run; then
      printf 'Would link publisher over identical copy: %s -> %s\n' "$dest_file" "$source_file"
    else
      rm -- "$dest_file"
      ln -s -- "$source_file" "$dest_file"
      printf 'Linked publisher over identical copy: %s -> %s\n' "$dest_file" "$source_file"
    fi
  elif [ -e "$dest_file" ] || [ -L "$dest_file" ]; then
    printf 'Skipped publisher, something else is at %s\n' "$dest_file" >&2
  elif $dry_run; then
    printf 'Would link publisher: %s -> %s\n' "$dest_file" "$source_file"
  else
    mkdir -p -- "$3"
    ln -s -- "$source_file" "$dest_file"
    printf 'Linked publisher: %s -> %s\n' "$dest_file" "$source_file"
  fi
}

if $publishers; then
  install_publisher omp ts "$HOME/.omp/agent/extensions"
  install_publisher pi ts "$HOME/.pi/agent/extensions"
  install_publisher claude js "$HOME/.claude/hooks"
  install_publisher codex js "$HOME/.codex/hooks"
fi
