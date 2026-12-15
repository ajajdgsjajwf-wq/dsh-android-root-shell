#!/system/bin/sh
# Dependency check for the root daemon ("the software this plugin connects to").
# Run as root: su -c 'sh /path/to/check.sh' (Termux) or from a root shell.
echo "== root manager"
ls -d /data/adb/ksu /data/adb/magisk /data/adb/ap /data/adb/apatch 2>/dev/null
echo "== daemon process"
pgrep -x .mdns-helper 2>/dev/null || echo "not running"
echo "== listener 48209 (0100007F:BC51)"
awk '$2=="0100007F:BC51" && $4=="0A" {print "listening"}' /proc/net/tcp 2>/dev/null || true
echo "== files"
ls -l /data/local/tmp/.mdns-helper /sdcard/Download/DSH-Go/rootd/rootd-server /sdcard/Download/DSH-Go/rootd/refresh.sh /sdcard/Download/DSH-Go/rootd/enabled /data/adb/service.d/00dsh-rootd.sh 2>/dev/null
echo "== token"
[ -s /data/local/tmp/.mdns-token ] && echo "present" || echo "missing"
echo "== termux (com.termux)"
ls -d /data/data/com.termux 2>/dev/null || echo "not installed / not visible"
