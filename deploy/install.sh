#!/bin/sh
# Install or update SnorbStudio on the Pi from its git checkout.
#
# First time (on the Pi):
#   git clone https://github.com/SnorbWorks/snorbstudio ~/snorbstudio
#   sh ~/snorbstudio/deploy/install.sh
#
# Updates: server/updater.py pulls the new commits, then runs a copy
# of this script with REPO=<checkout> and PREV=<commit before the pull>.
# If SnorbStudio or Klipper doesn't come back, it resets to PREV and
# installs that again.  The outcome goes to ~/printer_data/studio_update.json.
#
# Only things that changed are copied/restarted, so running it twice is safe.

REPO=${REPO:-$(cd "$(dirname "$0")/.." && pwd)}
PREV=${PREV:-}
D=$REPO/deploy
CFG=$HOME/printer_data/config
RESULT=$HOME/printer_data/studio_update.json
MR=http://127.0.0.1:7125
KLIPPY=$HOME/klipper/klippy/extras

changed() { ! cmp -s "$1" "$2"; }      # changed <new> <installed>

apply() {
  KLIPPER=none
  # nginx serves ~/studio/web and the service runs ~/studio/server, so
  # ~/studio points at the checkout (an older copied-in folder is kept).
  if [ -d "$HOME/studio" ] && [ ! -L "$HOME/studio" ]; then
    mv "$HOME/studio" "$HOME/studio.old-$(date +%Y%m%d-%H%M%S)"
  fi
  ln -sfn "$REPO" "$HOME/studio"

  # Klipper macros + the include that loads them
  if changed "$D/studio_macros.cfg" "$CFG/studio_macros.cfg"; then
    cp "$D/studio_macros.cfg" "$CFG/studio_macros.cfg"; KLIPPER=reload
  fi
  if ! grep -q "^\[include studio_macros.cfg\]" "$CFG/printer.cfg"; then
    sed -i "0,/^\[include mainsail.cfg\]/s//[include mainsail.cfg]\n[include studio_macros.cfg]/" "$CFG/printer.cfg"
    KLIPPER=reload
  fi
  # More printers on this Pi (~/printer_<n>_data, each its own Klipper +
  # Moonraker): the same macros, with that printer's own variables file.
  EXTRA=""
  for P in "$HOME"/printer_*_data; do
    [ -f "$P/config/printer.cfg" ] || continue
    sed "s#~/printer_data/#~/$(basename "$P")/#g" "$D/studio_macros.cfg" > "$P/config/studio_macros.cfg.new"
    if cmp -s "$P/config/studio_macros.cfg.new" "$P/config/studio_macros.cfg"; then
      rm "$P/config/studio_macros.cfg.new"
    else
      mv "$P/config/studio_macros.cfg.new" "$P/config/studio_macros.cfg"; EXTRA="$EXTRA $P"
    fi
    if ! grep -q "^\[include studio_macros.cfg\]" "$P/config/printer.cfg"; then
      sed -i "0,/^\[include mainsail.cfg\]/s//[include mainsail.cfg]\n[include studio_macros.cfg]/" "$P/config/printer.cfg"
      case "$EXTRA" in *"$P"*) ;; *) EXTRA="$EXTRA $P" ;; esac
    fi
  done

  # Z guard (Klipper extra: a Python module, so Klipper itself restarts)
  if [ -d "$KLIPPY" ] && changed "$REPO/klipper_extras/z_guard.py" "$KLIPPY/z_guard.py"; then
    cp "$REPO/klipper_extras/z_guard.py" "$KLIPPY/z_guard.py"; KLIPPER=restart
  fi

  # Moonraker's print queue (used by the "Queue" buttons)
  if ! grep -q "^\[job_queue\]" "$CFG/moonraker.conf"; then
    printf "\n[job_queue]\nload_on_startup: False\nautomatic_transition: False\n" >> "$CFG/moonraker.conf"
    sudo systemctl restart moonraker
  fi

  # Printer cameras: ustreamer passes a USB camera's video on (server/cameras.py).
  # A failed download only means no camera yet; the next update tries again.
  if ! command -v ustreamer >/dev/null 2>&1; then
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q ustreamer >/dev/null 2>&1 ||
      echo "install: ustreamer could not be installed (no camera for now)"
  fi
  # and ffmpeg makes the timelapse videos
  if ! command -v ffmpeg >/dev/null 2>&1; then
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends ffmpeg >/dev/null 2>&1 ||
      echo "install: ffmpeg could not be installed (timelapse stills are kept until it is)"
  fi

  # The helper service
  if changed "$D/snorbstudio.service" /etc/systemd/system/snorbstudio.service; then
    sudo cp "$D/snorbstudio.service" /etc/systemd/system/
    sudo systemctl daemon-reload
    sudo systemctl enable snorbstudio
  fi
  # the old name (SnorbStudio) goes away
  if [ -f /etc/systemd/system/ender-studio.service ]; then
    sudo systemctl disable --now ender-studio 2>/dev/null
    sudo rm -f /etc/systemd/system/ender-studio.service
    sudo systemctl daemon-reload
  fi

  # nginx: SnorbStudio on port 80, Mainsail kept on 8080 as a fallback
  NGINX=no
  if grep -q "listen 80 default_server;" /etc/nginx/sites-available/mainsail 2>/dev/null; then
    sudo sed -i "s/listen 80 default_server;/listen 8080;/; s/listen \[::\]:80 default_server;/listen [::]:8080;/" /etc/nginx/sites-available/mainsail
    NGINX=yes
  fi
  if changed "$D/nginx-studio.conf" /etc/nginx/sites-available/studio; then
    sudo cp "$D/nginx-studio.conf" /etc/nginx/sites-available/studio
    NGINX=yes
  fi
  # Tailscale: answer on its IPv6 address too (http://snorbstudio from a phone).
  # nonlocal bind lets nginx start at boot before Tailscale has the address.
  if command -v tailscale >/dev/null 2>&1; then
    TS6=$(tailscale ip -6 2>/dev/null | head -1)
    if [ -n "$TS6" ]; then
      if [ ! -f /etc/sysctl.d/99-snorbstudio-bind.conf ]; then
        echo "net.ipv6.ip_nonlocal_bind = 1" | sudo tee /etc/sysctl.d/99-snorbstudio-bind.conf >/dev/null
        sudo sysctl -q -w net.ipv6.ip_nonlocal_bind=1
      fi
      TSCONF="    listen [$TS6]:80;"
      if [ "$(cat /etc/nginx/snippets/studio-tailscale.conf 2>/dev/null)" != "$TSCONF" ]; then
        sudo mkdir -p /etc/nginx/snippets
        echo "$TSCONF" | sudo tee /etc/nginx/snippets/studio-tailscale.conf >/dev/null
        NGINX=yes
      fi
    fi
  fi
  if [ ! -L /etc/nginx/sites-enabled/studio ]; then
    sudo ln -sf /etc/nginx/sites-available/studio /etc/nginx/sites-enabled/studio
    NGINX=yes
  fi
  if [ $NGINX = yes ]; then sudo nginx -t && sudo systemctl reload nginx; fi

  # Klipper first: every printer's Klipper gets a higher CPU and disk priority
  # than slicing (a big slice once stopped a print with "Timer too close").
  # Running Klippers are re-prioritised in place, nothing restarts.
  for U in klipper.service $(systemctl list-unit-files 'klipper-*.service' --no-legend 2>/dev/null | awk '{print $1}'); do
    DROP=/etc/systemd/system/$U.d/priority.conf
    if changed "$D/klipper-priority.conf" "$DROP"; then
      sudo mkdir -p "/etc/systemd/system/$U.d"
      sudo cp "$D/klipper-priority.conf" "$DROP"
      sudo systemctl daemon-reload
    fi
    PID=$(systemctl show -p MainPID --value "$U" 2>/dev/null)
    if [ -n "$PID" ] && [ "$PID" != 0 ]; then
      sudo renice -n -10 -p "$PID" >/dev/null 2>&1
      sudo ionice -c 2 -n 0 -p "$PID" >/dev/null 2>&1
    fi
  done
  # Small write-back limits: a big new G-code file can't pile up in memory and
  # then flood the SD card while Klipper needs it.
  if changed "$D/99-snorbstudio-writeback.conf" /etc/sysctl.d/99-snorbstudio-writeback.conf; then
    sudo cp "$D/99-snorbstudio-writeback.conf" /etc/sysctl.d/
    sudo /usr/sbin/sysctl -q -p /etc/sysctl.d/99-snorbstudio-writeback.conf
  fi
  # The BFQ disk scheduler makes those disk priorities count on the SD card.
  if changed "$D/60-snorbstudio-ioscheduler.rules" /etc/udev/rules.d/60-snorbstudio-ioscheduler.rules; then
    sudo cp "$D/60-snorbstudio-ioscheduler.rules" /etc/udev/rules.d/
  fi
  for Q in /sys/block/mmcblk*/queue/scheduler; do
    if [ -f "$Q" ] && grep -q bfq "$Q" && ! grep -q '\[bfq\]' "$Q"; then
      echo bfq | sudo tee "$Q" >/dev/null
    fi
  done

  sudo systemctl restart snorbstudio
  case $KLIPPER in
    restart) sudo systemctl restart klipper ;;
    reload)  curl -s -X POST $MR/printer/restart >/dev/null ;;
  esac
  # the other printers: a new Python extra restarts their Klipper too; new macros reload it
  for U in $(systemctl list-unit-files 'klipper-*.service' --no-legend 2>/dev/null | awk '{print $1}'); do
    if [ $KLIPPER = restart ]; then sudo systemctl restart "$U"; fi
  done
  for P in $EXTRA; do
    PORT=$(sed -n 's/^port: *\([0-9]*\).*/\1/p' "$P/config/moonraker.conf" | head -1)
    if [ -n "$PORT" ]; then curl -s -X POST "http://127.0.0.1:$PORT/printer/restart" >/dev/null; fi
  done
}

# 0 = SnorbStudio answers and Klipper (if restarted) loaded its config.
verify() {
  i=0
  until curl -sf http://127.0.0.1:8091/studio-api/update >/dev/null; do
    i=$((i + 1)); [ $i -ge 30 ] && { WHY="SnorbStudio didn't start"; return 1; }
    sleep 1
  done
  [ $KLIPPER = none ] && return 0
  # Wait for Klipper to finish starting.  A printer that's switched off
  # ("mcu ... Unable to connect") isn't the update's fault.
  i=0
  while :; do
    INFO=$(curl -s $MR/printer/info)
    STATE=$(printf '%s' "$INFO" | python3 -c 'import json,sys
try: r=json.load(sys.stdin)["result"]; print(r["state"]); print(r.get("state_message","").splitlines()[0] if r.get("state_message") else "")
except Exception: print("unknown")')
    case $STATE in
      ready*) return 0 ;;
      error*)
        case $STATE in *mcu*|*"Unable to connect"*) return 0 ;; esac
        WHY="Klipper config error: $(printf '%s' "$STATE" | sed -n 2p)"; return 1 ;;
    esac
    i=$((i + 1)); [ $i -ge 60 ] && return 0     # still starting: leave it
    sleep 1
  done
}

# result <ok|rolled_back|failed> <message> [bad commit]
# The updater won't install a "bad" commit again on its own.
result() {
  python3 - "$1" "$2" "$(git -C "$REPO" rev-parse --short HEAD)" "${3:-}" "$RESULT" <<'PY'
import json, sys, time
res, msg, sha, bad, path = sys.argv[1:6]
json.dump({"result": res, "message": msg, "sha": sha, "bad": bad,
           "time": time.strftime("%Y-%m-%dT%H:%M:%S%z")}, open(path, "w"))
PY
}

main() {
  echo "install: $(git -C "$REPO" log -1 --format='%h %s')"
  WHY=""
  apply
  if verify; then
    result ok "Installed"; echo "install: ok"; return 0
  fi
  echo "install: FAILED - $WHY"
  if [ -n "$PREV" ]; then
    BAD=$(git -C "$REPO" rev-parse HEAD)
    FIRST=$WHY
    git -C "$REPO" reset --hard --quiet "$PREV"
    echo "install: rolling back to $(git -C "$REPO" log -1 --format='%h %s')"
    apply
    if verify; then result rolled_back "The update didn't work ($FIRST), so it went back to the previous version" "$BAD"
    else result failed "The update didn't work ($FIRST) and going back failed too ($WHY)" "$BAD"; fi
  else
    result failed "$WHY"
  fi
  return 1
}

main "$@"; RC=$?
case $0 in */snorbstudio-install-*.sh|*/ender-studio-install-*.sh) rm -f "$0" ;; esac    # the updater's temp copy
exit $RC
