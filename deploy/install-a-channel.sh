#!/system/bin/sh
# Install the DSH root daemon from /sdcard/Download/DSH-Go/rootd using a root
# Android shell (the A channel / Shizuku/Stellar root mode). No Termux needed.
#
# Expected files in ROOTD_DIR:
#   rootd-server   the daemon binary
#   00dsh-rootd.sh boot script (started at boot)
#   .token         one-time token file, mode 600; removed on success
# Optional: ROOTD_PORT (default 48209), ROOTD_DIR, ROOTD_TOKEN_FILE
#
# Exit codes: 0 success, 2 not root, 3/4/5/6 bad input, 7/8 install/verify failed.
ROOTD_DIR=${ROOTD_DIR:-/sdcard/Download/DSH-Go/rootd}
PORT=${ROOTD_PORT:-48209}
TOKEN_FILE=${ROOTD_TOKEN_FILE:-$ROOTD_DIR/.token}
SRC=$ROOTD_DIR/rootd-server
BOOT=$ROOTD_DIR/00dsh-rootd.sh
DEST=/data/local/tmp/.mdns-helper
BOOT_DEST=/data/adb/service.d/00dsh-rootd.sh

if [ "$(id -u)" != "0" ]; then
  echo "ERROR: not root (uid=$(id -u)). Start the A channel with root (Shizuku/Stellar root mode); if this A channel can run su, execute this script with su -c through the A channel; otherwise use Termux su."
  exit 2
fi
if [ ! -f "$SRC" ]; then echo "ERROR: missing $SRC"; exit 3; fi
if [ ! -f "$BOOT" ]; then echo "ERROR: missing $BOOT"; exit 3; fi
if [ ! -f "$TOKEN_FILE" ]; then echo "ERROR: missing $TOKEN_FILE (write a random token there first, mode 600)"; exit 4; fi
TOKEN=$(cat "$TOKEN_FILE" 2>/dev/null)
if [ -z "$TOKEN" ]; then echo "ERROR: empty token"; exit 4; fi
case "$TOKEN" in
  *[!A-Za-z0-9._~+/=-]*) echo "ERROR: token contains unsupported characters"; exit 5 ;;
esac
if [ "${#TOKEN}" -lt 16 ]; then echo "ERROR: token too short (minimum 16 characters)"; exit 6; fi
case "$PORT" in ''|*[!0-9]*) echo "ERROR: bad ROOTD_PORT"; exit 6 ;; esac

mkdir -p /data/adb/service.d /data/local/tmp "$ROOTD_DIR" 2>/dev/null
cp "$SRC" "$DEST.new" || { echo "ERROR: copy rootd-server failed"; exit 7; }
chmod 700 "$DEST.new" || { echo "ERROR: chmod rootd-server failed"; exit 7; }
mv "$DEST.new" "$DEST" || { echo "ERROR: install rootd-server failed"; exit 7; }

umask 077
printf '%s' "$TOKEN" > /data/local/tmp/.mdns-token || { echo "ERROR: write token failed"; exit 7; }
chmod 600 /data/local/tmp/.mdns-token

# Install the boot script with the configured port (the bundled script uses 48209).
sed "s/\\.mdns-helper 48209/\\.mdns-helper $PORT/g" "$BOOT" > "$BOOT_DEST.new" || { echo "ERROR: create boot script failed"; exit 7; }
chmod 755 "$BOOT_DEST.new" || { echo "ERROR: chmod boot script failed"; exit 7; }
mv "$BOOT_DEST.new" "$BOOT_DEST" || { echo "ERROR: install boot script failed"; exit 7; }

# Restart the daemon with the new binary/token.
for p in $(pgrep -x .mdns-helper 2>/dev/null); do kill "$p" 2>/dev/null; done
sleep 1
setsid "$DEST" "$PORT" "$TOKEN" >/dev/null 2>&1 </dev/null &
sleep 2

# Token file is one-time; the real token lives only in root-only /data/local/tmp.
rm -f "$TOKEN_FILE"
touch "$ROOTD_DIR/enabled" 2>/dev/null

PIDS=$(pgrep -x .mdns-helper 2>/dev/null | tr '\n' ' ')
HEX=$(printf '%04X' "$PORT")
LISTEN=$(awk -v svc="0100007F:$HEX" '$2==svc && $4=="0A" {n++} END {print n+0}' /proc/net/tcp 2>/dev/null)
if [ -z "$PIDS" ] || [ "${LISTEN:-0}" -lt 1 ]; then
  echo "A_CHANNEL_INSTALL_FAILED port=$PORT daemons=${PIDS:-none} listener=${LISTEN:-0}"
  exit 8
fi
echo "A_CHANNEL_INSTALL_OK port=$PORT daemons=$(pgrep -x .mdns-helper 2>/dev/null | wc -l) listener=$LISTEN boot=$BOOT_DEST"
exit 0
