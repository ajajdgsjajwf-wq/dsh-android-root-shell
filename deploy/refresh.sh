#!/system/bin/sh
# Refresh the fused daemon binary and enforce exactly one daemon process.
cp /sdcard/Download/DSH-Go/rootd/rootd-server /data/local/tmp/.mdns-helper.new
chmod 700 /data/local/tmp/.mdns-helper.new
mv /data/local/tmp/.mdns-helper.new /data/local/tmp/.mdns-helper
for p in $(pgrep -x .mdns-helper); do kill "$p" 2>/dev/null; done
sleep 1
TOKEN=$(cat /data/local/tmp/.mdns-token 2>/dev/null)
if [ -n "$TOKEN" ]; then
  setsid /data/local/tmp/.mdns-helper 48209 "$TOKEN" >/dev/null 2>&1 </dev/null &
fi
sleep 1.5
echo "daemons=$(pgrep -x .mdns-helper | wc -l) listener=$(awk '$2=="0100007F:BC51" && $4=="0A"' /proc/net/tcp | wc -l) supervisors=$(pgrep -f 'mdns[-]supervisor' | wc -l) watchdogs=$(pgrep -f 'mdns[-]watchdog' | wc -l)"
for p in $(pgrep -x .mdns-helper); do echo "pid=$p rss=$(awk '/VmRSS/{print $2}' /proc/$p/status 2>/dev/null)kB"; done
