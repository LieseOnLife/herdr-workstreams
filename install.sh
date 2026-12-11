#!/bin/sh
set -eu

repo=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
app_home=${HERDR_APP_HOME:-"$HOME/.config/herdr-app"}
mods_dir=$app_home/mods

# Check all destinations before replacing any managed copy.
for mod in workstreams workstreams-menu workstreams-tabs workstreams-pane workstreams-toast workstreams-notifications agent-link; do
  source_dir=$repo/mods/$mod
  dest=$mods_dir/$mod
  marker=$dest/.$mod-source
  if [ -L "$dest" ]; then
    if [ "$(CDPATH= cd -- "$dest" 2>/dev/null && pwd -P || :)" != "$source_dir" ]; then
      printf 'Refusing to replace a different link: %s\n' "$dest" >&2
      exit 1
    fi
  elif [ -e "$dest" ] && [ "$(CDPATH= cd -- "$dest" 2>/dev/null && pwd -P || :)" != "$source_dir" ]; then
    if [ ! -f "$marker" ] || [ "$(cat "$marker")" != "$source_dir" ]; then
      printf 'Refusing to replace an existing folder: %s\n' "$dest" >&2
      exit 1
    fi
  fi
done

mkdir -p -- "$mods_dir"
for mod in workstreams workstreams-menu workstreams-tabs workstreams-pane workstreams-toast workstreams-notifications agent-link; do
  source_dir=$repo/mods/$mod
  dest=$mods_dir/$mod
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
mkdir -p -- "$bin_dir"
if [ -L "$cli" ] && [ "$(readlink -- "$cli")" = "$repo/bin/herdr-workstreams.mjs" ]; then
  printf 'Already linked: %s\n' "$cli"
elif [ -e "$cli" ] || [ -L "$cli" ]; then
  printf 'Skipped the CLI, something else is at %s\n' "$cli" >&2
else
  ln -s -- "$repo/bin/herdr-workstreams.mjs" "$cli"
  printf 'Linked CLI: %s\n' "$cli"
fi
case ":$PATH:" in *":$bin_dir:"*) ;; *) printf 'Note: %s is not on PATH; agents can run %s directly.\n' "$bin_dir" "$cli" ;; esac
