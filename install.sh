#!/bin/sh
set -e
SRC="$(dirname "$0")/control-center@HazellFernandez"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
DEST="$DATA/cinnamon/applets"
mkdir -p "$DEST"
cp -r "$SRC" "$DEST/"
# Pasang terjemahan agar applet mengikuti bahasa sistem
for mo in "$SRC"/locale/*/LC_MESSAGES/*.mo; do
    lang="${mo%/LC_MESSAGES/*}"
    lang="${lang##*/}"
    mkdir -p "$DATA/locale/$lang/LC_MESSAGES"
    cp "$mo" "$DATA/locale/$lang/LC_MESSAGES/"
done
case "${LC_ALL:-${LC_MESSAGES:-$LANG}}" in
    id*) echo "Terpasang. Muat ulang Cinnamon, lalu tambahkan Control Center ke panel." ;;
    *) echo "Installed. Restart Cinnamon, then add Control Center to the panel." ;;
esac
