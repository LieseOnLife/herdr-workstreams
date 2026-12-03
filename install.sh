#!/bin/sh
set -eu

repo=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
app_home=${HERDR_APP_HOME:-"$HOME/.config/herdr-app"}
mods_dir=$app_home/mods

# Check all destinations before replacing any managed copy.
for mod in workstreams workstreams-menu workstreams-tabs workstreams-pane; do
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
for mod in workstreams workstreams-menu workstreams-tabs workstreams-pane; do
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
