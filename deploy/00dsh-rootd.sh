#!/system/bin/sh
# Start the fused DSH root daemon once at boot (detached). The daemon calls the
# plugin review service on 127.0.0.1:48210 before executing (fail-closed; set
# DSH_ROOTD_REVIEW_PORT to change the port). The daemon itself
# opens its loopback listener only while the local engine runs and the plugin
# flag file exists, so no supervisor or watchdog process is needed.
if ! pgrep -x .mdns-helper >/dev/null 2>&1; then
  TOKEN=$(cat /data/local/tmp/.mdns-token 2>/dev/null)
  if [ -n "$TOKEN" ]; then
    setsid /data/local/tmp/.mdns-helper 48209 "$TOKEN" >/dev/null 2>&1 </dev/null &
  fi
fi
